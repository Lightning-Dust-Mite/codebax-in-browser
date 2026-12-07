"""Eligibility filter and frame builder for the Gate B PARTIAL bucket (ADR-0016 section 6.2, S2d; docs/corpus/PARTIAL-BUCKET.md).

The partial bucket is the set of repositories whose ONLY partial reason is a package `extends` (`extends-not-relative:<spec>` in
`apps/extension/src/indexer/ts/projects.ts`) that is NOT a workspace package inside the snapshot (S2a resolves those, so they leave the
bucket). Pure functions over config FACTS (tsconfig `extends` specifiers, workspace package names, scan completeness); no I/O besides
`main`, no network, and nothing from an analysed repository is ever executed. The offline facts can only exclude repositories and flag
candidates: the authoritative "only partial reason" check is the indexer's own `partialReasons` (S2b1), recorded as a precondition
before any label (`confirm_with_indexer`).
"""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

ELIGIBLE = "eligible"
CANDIDATE_UNVERIFIED = "candidate_unverified"
EXCLUDED = "excluded"
REASON_PREFIX = "extends-not-relative:"


def is_relative(spec: str) -> bool:
    """TypeScript treats `.`, `..`, `./x` and `../x` as relative (file) extends; anything else is a package specifier."""
    return spec in (".", "..") or spec.startswith(("./", "../"))


def package_name(spec: str) -> str:
    """`@scope/name/sub/path` -> `@scope/name`; `name/sub` -> `name`."""
    parts = spec.split("/")
    return "/".join(parts[:2]) if spec.startswith("@") else parts[0]


def package_specs(record: Mapping[str, Any]) -> list[str]:
    """Sorted distinct package `extends` specifiers over all scanned configs of one repository record."""
    specs = {s for c in record["configs"] for s in c["extends"] if isinstance(s, str) and not is_relative(s)}
    return sorted(specs)


def partial_reasons(record: Mapping[str, Any], *, external_only: bool = True) -> list[str]:
    """`extends-not-relative:<spec>` reasons, by default only for specifiers that no workspace package of the snapshot resolves."""
    workspace = set(record.get("workspace_packages") or [])
    return [REASON_PREFIX + s for s in package_specs(record) if not (external_only and package_name(s) in workspace)]


def scan_complete(record: Mapping[str, Any]) -> bool:
    return (
        not record["tree_truncated"]
        and not record["parse_fail"]
        and record["n_tsconfig_total"] > 0
        and record["n_fetched"] >= record["n_tsconfig_total"]
    )


def decide(record: Mapping[str, Any], *, complete_corpus: frozenset[str] = frozenset()) -> dict[str, Any]:
    """Frame decision for one repository record: status, stable reasons and the facts they came from. Deterministic."""
    repo = record["repo"]
    notes: list[str] = []
    if repo.lower() in complete_corpus:
        return _result(record, EXCLUDED, ["in-complete-corpus"], [], notes)
    if record["n_tsconfig_total"] == 0 or (record["n_fetched"] == 0 and not record["parse_fail"]):
        return _result(record, EXCLUDED, ["no-tsconfig-observed"], [], notes)
    if record["parse_fail"]:
        return _result(record, EXCLUDED, ["config-parse-failure"], [], notes)
    all_pkg = package_specs(record)
    external = partial_reasons(record)
    if not all_pkg:
        return _result(
            record, EXCLUDED, ["no-package-extends-observed"], [], ["scan is a lower bound"] if not scan_complete(record) else []
        )
    if not external:
        return _result(record, EXCLUDED, ["workspace-resolved-only"], [], notes)
    if record.get("workspace_packages") is None:
        notes.append("workspace packages not checked: a spec may resolve inside the snapshot")
    if not scan_complete(record):
        notes.append(f"scan covers {record['n_fetched']} of {record['n_tsconfig_total']} tsconfigs: other partial reasons may exist")
    status = ELIGIBLE if not notes else CANDIDATE_UNVERIFIED
    return _result(record, status, [], external, notes)


def _result(record: Mapping[str, Any], status: str, why_not: list[str], reasons: list[str], notes: list[str]) -> dict[str, Any]:
    return {
        "repo": record["repo"],
        "sha": record["sha"],
        "status": status,
        "excluded_because": why_not,
        "partial_reasons": reasons,
        "notes": notes,
        "scan": {"fetched": record["n_fetched"], "total": record["n_tsconfig_total"], "truncated": bool(record["tree_truncated"])},
    }


def build_frame(
    records: Sequence[Mapping[str, Any]], *, complete_corpus: Sequence[str] = (), design_exposed: Sequence[str] = ()
) -> dict[str, Any]:
    """Frame = every repository that is `eligible` or `candidate_unverified`, sorted by lower-cased name.

    `design_exposed` repositories were used to design or tune the Tier A rule and are tagged so the split forces them to dev.
    """
    corpus = frozenset(n.lower() for n in complete_corpus)
    exposed = {n.lower() for n in design_exposed}
    names = [r["repo"].lower() for r in records]
    if len(set(names)) != len(names):
        raise ValueError("duplicate repositories in the frame input")
    decisions = sorted((decide(r, complete_corpus=corpus) for r in records), key=lambda d: d["repo"].lower())
    for d in decisions:
        d["design_exposed"] = d["repo"].lower() in exposed
    members = [d for d in decisions if d["status"] != EXCLUDED]
    return {
        "schema": "gateb-partial-frame/v1",
        "members": members,
        "excluded": [d for d in decisions if d["status"] == EXCLUDED],
        "counts": {
            "records": len(decisions),
            ELIGIBLE: sum(1 for d in members if d["status"] == ELIGIBLE),
            CANDIDATE_UNVERIFIED: sum(1 for d in members if d["status"] == CANDIDATE_UNVERIFIED),
            EXCLUDED: len(decisions) - len(members),
        },
        "confirm_with_indexer": "each member must show exactly these partialReasons in the indexer (S2b1) before any label",
    }


def main(input_path: str, corpus_split_path: str) -> None:
    """Print the frame for a frame-input file; `corpus_split_path` is corpus/split-TypeScript.json (complete-bucket repositories)."""
    data = json.loads(Path(input_path).read_text(encoding="utf-8"))
    split = json.loads(Path(corpus_split_path).read_text(encoding="utf-8"))
    corpus = [r["full_name"] for r in split["repos"]]
    print(json.dumps(build_frame(data["records"], complete_corpus=corpus, design_exposed=DESIGN_EXPOSED), indent=1))


# Repositories whose snapshots informed the Tier A rule (partial-config REPORT section 3): they may not be heldout.
DESIGN_EXPOSED = ("sindresorhus/ky", "TanStack/query", "pmndrs/zustand", "unjs/ofetch")

if __name__ == "__main__":
    import sys

    main(sys.argv[1], sys.argv[2])
