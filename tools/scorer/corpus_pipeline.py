"""Frame construction and packet generation for the dev pilot (docs/corpus/SAMPLING-PLAN.md, PROTOCOL.md amendment A5).

Python facts come from the standard library, TypeScript facts from the `ts_facts` extractor (TS_MODULE_DIR; TypeScript alias closure follows
relative module specifiers only, not `tsconfig` paths or packages). Packet generation and `run` work on the
DEV split only and refuse `heldout`. `frame_counts` (CLI `--count-only`) also counts a heldout frame, returning aggregates only, and
needs a named amendment (`--authorised-by`); `RepoFrame` accepts heldout only with the same name. Counting a heldout frame is a
heldout read that A6 and a reuse-log entry must precede. Packets are blind (see `corpus_candidates.packet`): they carry no stratum,
inclusion probability or engine output; the stratum and pi stay in the frame and the `draw.json` that the adjudicator never
receives.

    python3 corpus_pipeline.py corpus/split-Python.json corpus/fetch-Python.json OUT_DIR --size 20
"""

import argparse
import json
import os
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from corpus_candidates import ImportGraph, RepoIndex, candidate_sites, packet, resolve_ts_module
from corpus_classify import classify_all
from corpus_eligibility import is_excluded, parse_gitattributes
from corpus_fetch import cache_tree, default_cache, kept_files, tree_hash
from corpus_py_facts import py_facts, py_imports
from corpus_sample import DrawPlan, FrameEntry, draw, frame, plan_draw, project, seed_for
from corpus_ts_run import ts_repo_facts

# bind nothing referenceable, or are not pooled by decision: object literal properties (A5 item 6), imported names (A6 item 2:
# their references are labelled through the original declaration)
FRAME_EXCLUDED_STRATA = frozenset({"type_level", "bodyless_parameter", "object_property", "imported"})


def screen_files(root: Path, files: Sequence[str]) -> tuple[list[str], list[str]]:
    """Split fetched files into scanned and excluded by the section 2 globs and the repository's `.gitattributes`."""
    attrs = root / ".gitattributes"
    patterns = parse_gitattributes(attrs.read_text(encoding="utf-8", errors="replace")) if attrs.is_file() else []
    kept = [f for f in files if not is_excluded(f, patterns)]
    return kept, [f for f in files if is_excluded(f, patterns)]


class RepoFrame:
    """Facts, index and import graph of one repository, so candidates of any drawn symbol can be computed on demand."""

    def __init__(
        self,
        root: Path,
        files: Sequence[str],
        repo: str,
        split: str,
        language: str = "Python",
        ts_module_dir: Path | None = None,
        authorised_by: str | None = None,
    ) -> None:
        if split not in ("dev", "heldout"):
            raise ValueError(f"unknown split {split!r}")
        if split == "heldout" and not authorised_by:
            raise PermissionError("heldout trees are not read here: name the merged amendment, after its reuse-log entry")
        if not root.is_dir() or not files:
            raise FileNotFoundError(f"{repo}: cached tree missing or empty at {root.name}; run corpus_fetch first")
        self.root, self.repo, self.split = root, repo, split
        self._lines: dict[str, list[str]] = {}
        self.files, self.excluded_files = screen_files(root, files)
        self.graph: ImportGraph | None = None
        self.facts: Mapping[str, Any]  # the Python and TypeScript extractors share decls, sites and unparsed
        if language == "TypeScript":
            if ts_module_dir is None:
                raise ValueError("TypeScript frames need ts_module_dir (a TypeScript 5.x node_modules)")
            self.facts = ts_repo_facts(root, self.files, ts_module_dir)
            self.graph = ImportGraph(
                self.facts.get("imports", []), self.files, lambda files, importer, spec, _level: resolve_ts_module(files, importer, spec)
            )
        elif language == "Python":
            self.facts = py_facts(root, self.files)
            imports = []
            for rel in self.files:
                if rel not in self.facts["unparsed"]:
                    imports += py_imports((root / rel).read_text(encoding="utf-8"), rel)
            self.graph = ImportGraph(imports, self.files)
        else:
            raise ValueError(f"unknown language {language!r}")
        self.index = RepoIndex(self.facts["sites"])
        self.strata = classify_all(self.facts["decls"], self.facts["sites"])
        self.decls = {d["sym_id"]: d for d in self.facts["decls"]}
        self.dropped_by_stratum = {k: sum(1 for s in self.strata.values() if s == k) for k in sorted(FRAME_EXCLUDED_STRATA)}
        self.dropped = sum(self.dropped_by_stratum.values())
        self.entries: list[FrameEntry] = [
            {
                "sym_id": f"{repo}|{d['sym_id']}",
                "repo": repo,
                "split": split,
                "stratum": self.strata[d["sym_id"]],
                "k": candidate_sites(d, self.index, self.graph)["k"],
            }
            for d in self.facts["decls"]
            if self.strata[d["sym_id"]] not in FRAME_EXCLUDED_STRATA
        ]

    def candidates(self, frame_id: str) -> dict[str, Any]:
        return candidate_sites(self.decls[frame_id.split("|", 1)[1]], self.index, self.graph)

    def lines(self, rel: str) -> list[str]:
        if rel not in self._lines:
            self._lines[rel] = (self.root / rel).read_text(encoding="utf-8").split("\n")
        return self._lines[rel]

    def counts(self) -> dict[str, Any]:
        return {
            "files": len(self.files),
            "excluded_files": len(self.excluded_files),
            "declarations": len(self.facts["decls"]),
            "dropped_by_frame_rule": self.dropped,
            "dropped_by_stratum": self.dropped_by_stratum,
            "entries": len(self.entries),
            "unparsed": len(self.facts["unparsed"]),
        }


def make_packet(rf: RepoFrame, frame_id: str, seed: int, sha: str, tree_hash: str) -> dict[str, Any]:
    decl = rf.decls[frame_id.split("|", 1)[1]]
    cand = rf.candidates(frame_id)
    return packet(
        # only what the packet needs: kind, scope and flags are never handed over, so they cannot leak by iteration
        {"sym_id": frame_id, "name": decl["name"], "file": decl["file"], "line": decl["line"], "col_cp": decl["col_cp"]},
        cand["sites"],
        repo=rf.repo,
        sha=sha,
        tree_hash=tree_hash,
        seed=seed,
        read_lines=rf.lines,
    )


def run(split_path: Path, fetch_path: Path, out: Path, size: int, split: str = "dev", ts_module_dir: Path | None = None) -> dict[str, Any]:
    if split != "dev":
        raise PermissionError("heldout frame counting is a heldout read: write A6 and a reuse-log entry first")
    spec = json.loads(split_path.read_text(encoding="utf-8"))
    fetched = {r["full_name"]: r for r in json.loads(fetch_path.read_text(encoding="utf-8"))["records"]}
    language = spec["language"]
    seed = seed_for(language)
    cache = default_cache()
    frames: dict[str, RepoFrame] = {}
    entries: list[FrameEntry] = []
    for repo in spec["repos"]:
        if repo["split"] != split:
            continue
        rec = fetched[repo["full_name"]]
        root = cache_tree(cache, repo["full_name"], rec["sha"], language)
        files = kept_files(root, language)
        if tree_hash(root, files) != rec["tree_hash"]:
            raise ValueError(f"{repo['full_name']}: cached tree does not match its recorded tree_hash; refetch before drawing")
        frames[repo["full_name"]] = RepoFrame(root, files, repo["full_name"], split, language, ts_module_dir)
        entries += frames[repo["full_name"]].entries
    part = frame(entries, split)
    orders = draw(part["eligible"], seed, split)
    proj = project(orders["main"], part["eligible"], min(size, len(orders["main"])))
    out.mkdir(parents=True, exist_ok=True)
    for entry in orders["main"][: proj["stopped_after"]]:
        rf = frames[entry["repo"]]
        rec = fetched[entry["repo"]]
        pkt = make_packet(rf, entry["sym_id"], seed, rec["sha"], rec["tree_hash"])
        (out / f"packet-{pkt['packet_id']}.json").write_text(json.dumps(pkt, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    summary = {
        "language": language,
        "split": split,
        "seed": seed,
        "frame_symbols": len(part["eligible"]),
        "excluded": part["excluded"],
        "per_repo": {name: f.counts() for name, f in frames.items()},
        "dropped_by_frame_rule": sum(f.dropped for f in frames.values()),
        "dropped_by_stratum": {k: sum(f.dropped_by_stratum[k] for f in frames.values()) for k in sorted(FRAME_EXCLUDED_STRATA)},
        "excluded_files": sum(len(f.excluded_files) for f in frames.values()),
        "stopped_after": proj["stopped_after"],
        "pi": proj["pi"],
        "strata": {s: sum(1 for e in part["eligible"] if e["stratum"] == s) for s in sorted({e["stratum"] for e in part["eligible"]})},
    }
    (out / "draw.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    return summary


def frame_counts(
    split_path: Path, fetch_path: Path, split: str, ts_module_dir: Path | None = None, authorised_by: str | None = None
) -> dict[str, Any]:
    """Counts only: no symbol id, packet or draw leaves this function, so counting a heldout frame reads the trees but lists nothing.

    Heldout needs `authorised_by` (the merged amendment identifier; a tripwire, not a verification) and a reuse-log entry first."""
    if split not in ("dev", "heldout"):
        raise ValueError(f"unknown split {split!r}")
    if split == "heldout" and not authorised_by:
        raise PermissionError("heldout frame counting refused before any tree is read: name the merged amendment")
    spec = json.loads(split_path.read_text(encoding="utf-8"))
    fetched = {r["full_name"]: r for r in json.loads(fetch_path.read_text(encoding="utf-8"))["records"]}
    language = spec["language"]
    cache = default_cache()
    entries: list[FrameEntry] = []
    per_repo: dict[str, dict[str, Any]] = {}
    dropped: dict[str, int] = {k: 0 for k in sorted(FRAME_EXCLUDED_STRATA)}
    for repo in spec["repos"]:
        if repo["split"] != split:
            continue
        rec = fetched[repo["full_name"]]
        try:
            root = cache_tree(cache, repo["full_name"], rec["sha"], language)
            files = kept_files(root, language)
            if tree_hash(root, files) != rec["tree_hash"]:
                raise ValueError("cached tree does not match its recorded tree_hash; refetch before counting")
            rf = RepoFrame(root, files, repo["full_name"], split, language, ts_module_dir, authorised_by)
        except Exception as exc:
            if split != "heldout":
                raise
            # a heldout failure must not carry symbol ids, paths or extractor stderr into a traceback: class and repository only
            raise RuntimeError(f"heldout frame count failed for {repo['full_name']}: {type(exc).__name__}") from None
        per_repo[repo["full_name"]] = rf.counts()
        for k, n in rf.dropped_by_stratum.items():
            dropped[k] += n
        entries += rf.entries
    try:
        part = frame(entries, split)
    except Exception as exc:
        if split != "heldout":
            raise
        raise RuntimeError(f"heldout frame count failed: {type(exc).__name__}") from None
    eligible = part["eligible"]
    sites_by_stratum: dict[str, int] = {}
    repos_with_entries: set[str] = set()
    for e in eligible:
        sites_by_stratum[e["stratum"]] = sites_by_stratum.get(e["stratum"], 0) + e["k"]
        repos_with_entries.add(e["repo"])
    return {
        "language": language,
        "split": split,
        "authorised_by": authorised_by,
        "frame_symbols": len(eligible),
        "repos_in_frame": len(repos_with_entries),
        "excluded": part["excluded"],
        "per_repo": per_repo,
        "dropped_by_stratum": dropped,
        "frame_symbols_by_stratum": {s: sum(1 for e in eligible if e["stratum"] == s) for s in sorted(sites_by_stratum)},
        "frame_sites_by_stratum": dict(sorted(sites_by_stratum.items())),
    }


def load_plan(plan_path: Path, language: str) -> DrawPlan:
    """The pre-registered budgets of one language (`corpus/heldout-draw-plan.json`), validated: positive integers and a share in (0, 1]."""
    spec = json.loads(plan_path.read_text(encoding="utf-8"))
    if spec.get("format") != "heldout-draw-plan/1" or language not in spec.get("languages", {}):
        raise ValueError("not a heldout-draw-plan/1 file with an entry for this language")
    raw = spec["languages"][language]
    plan: DrawPlan = {
        "main_symbols": raw["main_symbols"],
        "high_fanout_symbols": raw["high_fanout_symbols"],
        "high_fanout_site_ceiling": raw["high_fanout_site_ceiling"],
        "supplement_per_stratum": raw["supplement_per_stratum"],
        "double_label_share": raw["double_label_share"],
    }
    ints = [plan["main_symbols"], plan["high_fanout_symbols"], plan["high_fanout_site_ceiling"], plan["supplement_per_stratum"]]
    if not all(isinstance(n, int) and not isinstance(n, bool) and n > 0 for n in ints):
        raise ValueError("plan budgets must be positive integers")
    share = plan["double_label_share"]
    if isinstance(share, bool) or not isinstance(share, float | int) or not 0 < share <= 1:
        raise ValueError("double_label_share must be in (0, 1]")
    return plan


def draw_heldout(
    split_path: Path, fetch_path: Path, out: Path, plan_path: Path, authorised_by: str, ts_module_dir: Path | None = None
) -> dict[str, Any]:
    """Draw the heldout labelling plan and write the BLIND packets (no stratum, pi or frame id) to `out/packets/` and a
    coordinator-only `out/coordinator/draw.json` (roles, strata, the double-label set, skipped symbols): give adjudicators
    `packets/` and nothing else. Refuses a non-empty `out`.

    Needs the merged amendment name (a tripwire, not a verification) and the committed plan; failures are reduced to the
    exception class and repository, so no heldout symbol, path or extractor message reaches a traceback."""
    if not authorised_by:
        raise PermissionError("heldout draw refused before any tree is read: name the merged amendment")
    spec = json.loads(split_path.read_text(encoding="utf-8"))
    fetched = {r["full_name"]: r for r in json.loads(fetch_path.read_text(encoding="utf-8"))["records"]}
    language = spec["language"]
    plan = load_plan(plan_path, language)
    seed = seed_for(language)
    cache = default_cache()
    frames: dict[str, RepoFrame] = {}
    entries: list[FrameEntry] = []
    for repo in spec["repos"]:
        if repo["split"] != "heldout":
            continue
        rec = fetched[repo["full_name"]]
        try:
            root = cache_tree(cache, repo["full_name"], rec["sha"], language)
            files = kept_files(root, language)
            if tree_hash(root, files) != rec["tree_hash"]:
                raise ValueError("cached tree does not match its recorded tree_hash")
            rf = RepoFrame(root, files, repo["full_name"], "heldout", language, ts_module_dir, authorised_by)
        except Exception as exc:
            raise RuntimeError(f"heldout draw failed for {repo['full_name']}: {type(exc).__name__}") from None
        frames[repo["full_name"]] = rf
        entries += rf.entries
    try:
        part = frame(entries, "heldout")
        picks = plan_draw(part, seed, plan, "heldout", authorised_by)
        if out.exists() and any(out.iterdir()):
            raise FileExistsError("output directory is not empty")  # stale packets of an earlier plan must never mix into a new draw
        packets_dir, coordinator_dir = out / "packets", out / "coordinator"
        packets_dir.mkdir(parents=True)
        coordinator_dir.mkdir(parents=True)
        roles: dict[str, list[str]] = {}
        written: dict[str, str] = {}
        for role, group in (("main", picks["main"]), ("high_fanout", picks["high_fanout"]), ("supplement", picks["supplement"])):
            ids: list[str] = []
            for e in group:
                rec = fetched[e["repo"]]
                pkt = make_packet(frames[e["repo"]], e["sym_id"], seed, rec["sha"], rec["tree_hash"])
                if e["sym_id"] not in written:
                    (packets_dir / f"packet-{pkt['packet_id']}.json").write_text(
                        json.dumps(pkt, indent=1, ensure_ascii=False) + "\n", encoding="utf-8"
                    )
                    written[e["sym_id"]] = pkt["packet_id"]
                ids.append(written[e["sym_id"]])
            roles[role] = ids
        summary = {
            "language": language,
            "split": "heldout",
            "authorised_by": authorised_by,
            "seed": seed,
            "plan": plan,
            "frame_symbols": len(part["eligible"]),
            "main_pi": picks["main_pi"],
            "high_fanout_pi_approx": picks["high_fanout_pi_approx"],
            "high_fanout_sites": picks["high_fanout_sites"],
            "high_fanout_skipped": [{"sym_id": e["sym_id"], "k": e["k"]} for e in picks["high_fanout_skipped"]],
            "descriptive_strata": picks["descriptive_strata"],
            "packets_by_role": roles,
            "double_label_packets": [written[e["sym_id"]] for e in picks["double_label"]],
            "supplement_also_in_main": len(picks["supplement_also_in_main"]),
            "strata_of_packets": {
                written[e["sym_id"]]: e["stratum"] for g in (picks["main"], picks["high_fanout"], picks["supplement"]) for e in g
            },
        }
        (coordinator_dir / "draw.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
        return summary
    except Exception as exc:
        raise RuntimeError(f"heldout draw failed: {type(exc).__name__}") from None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Frame and blind packet generation (dev), or counts only (--count-only)")
    parser.add_argument("split_json", type=Path)
    parser.add_argument("fetch_json", type=Path)
    parser.add_argument("out_dir", type=Path, nargs="?")
    parser.add_argument("--size", type=int, default=20)
    parser.add_argument("--split", default="dev")
    parser.add_argument("--count-only", action="store_true", help="print frame counts only; nothing is drawn, listed or written")
    parser.add_argument("--authorised-by", default=None, help="merged amendment identifier; required for the heldout split")
    parser.add_argument(
        "--draw-heldout", type=Path, default=None, metavar="PLAN_JSON", help="draw the heldout labelling plan and write blind packets"
    )
    ns = parser.parse_args()
    ts_dir = Path(os.environ["TS_MODULE_DIR"]) if "TS_MODULE_DIR" in os.environ else None
    if ns.draw_heldout is not None:
        if ns.out_dir is None or ns.split != "heldout":
            parser.error("--draw-heldout needs out_dir and --split heldout")
        res = draw_heldout(ns.split_json, ns.fetch_json, ns.out_dir, ns.draw_heldout, ns.authorised_by or "", ts_dir)
        print(
            json.dumps(
                {
                    k: v
                    for k, v in res.items()
                    if k not in ("packets_by_role", "double_label_packets", "strata_of_packets", "high_fanout_skipped")
                },
                indent=1,
            )
        )
        raise SystemExit(0)
    if ns.count_only:
        print(json.dumps(frame_counts(ns.split_json, ns.fetch_json, ns.split, ts_dir, ns.authorised_by), indent=1))
        raise SystemExit(0)
    if ns.out_dir is None:
        parser.error("out_dir is required unless --count-only")
    result = run(ns.split_json, ns.fetch_json, ns.out_dir, ns.size, ns.split, ts_dir)
    print(json.dumps({k: v for k, v in result.items() if k not in ("pi", "per_repo")}, indent=1))
