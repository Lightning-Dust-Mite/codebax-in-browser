"""Candidate sites and blind adjudication packets for sampled symbols (docs/corpus/SAMPLING-PLAN.md slice 5).

For a sampled declaration the candidate sites are every identifier-like site in the repository whose token equals the
declaration's name, taken from `corpus_py_facts` / `ts_facts` (tokens only: comments, docstrings and non-exact strings are
never sites). The aim is a SUPERSET of the true references. The only pruning is language-semantic and sound: a function-,
comprehension- or block-local declaration can only be referenced inside its own scope span, so candidates are cut to that
span. Nothing else is guessed away; the adjudicator decides, per candidate, target / not_target / optional.

The packet carries no analyzer output, stratum or inclusion probability (ADR-0005 principle 1): the adjudicator sees only
the repository, the pinned commit, the definition and the candidate sites with a few lines of context. Responses are
validated strictly so a missing or invented label cannot slip into the corpus.

Python alias closure (`from m import x as h`, followed through re-exports) is built on `py_imports`. Known limits:
TypeScript alias closure (`import {x as h}`, default imports) and constructor `as_class` / `as_init` handling are NOT done;
a reference reached only through such an alias is a missed candidate and biases recall upward. `import m as k; k.x` needs no
closure (the attribute token `x` already matches). Dynamic access (`getattr`, `__all__` string lookups beyond exact entries)
is out of scope for a candidate superset and must be disclosed.
High-fan-out symbols (more than `MAX_CANDIDATES`) are flagged, not truncated.
"""

import hashlib
import posixpath
from collections import defaultdict
from collections.abc import Callable, Collection, Mapping, Sequence
from typing import Any

MAX_CANDIDATES = 150
PACKET_FORMAT = "corpus-adjudication-packet/1"
LABELS = ("target", "not_target", "optional")


class RepoIndex:
    """Sites grouped by token, for one repository's facts."""

    def __init__(self, sites: Sequence[Mapping[str, Any]]) -> None:
        self.by_token: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
        for s in sites:
            self.by_token[s["token"]].append(s)


def _is_decl_site(site: Mapping[str, Any], decl: Mapping[str, Any]) -> bool:
    return site["file"] == decl["file"] and site["line"] == decl["line"] and site["col_cp"] == decl["col_cp"]


def resolve_module(files: Collection[str], importer: str, module: str, level: int) -> set[str]:
    """Repository files an import can refer to (a superset: absolute imports match any source-root prefix)."""
    parts = module.replace(".", "/") if module else ""
    if level > 0:
        base = posixpath.dirname(importer)
        for _ in range(level - 1):
            base = posixpath.dirname(base)
        stem = posixpath.join(base, parts) if parts else base
        wanted = {f"{stem}.py", posixpath.join(stem, "__init__.py")} if parts else {posixpath.join(stem, "__init__.py")}
        wanted = {w.lstrip("/") for w in wanted}
        return {f for f in files if f in wanted}
    if not parts:
        return set()
    tails = (f"{parts}.py", f"{parts}/__init__.py")
    return {f for f in files if any(f == t or f.endswith("/" + t) for t in tails)}


def alias_names(decl: Mapping[str, Any], imports: Sequence[Mapping[str, Any]], files: Collection[str]) -> set[tuple[str, str]]:
    """`(file, local name)` pairs, other than the declaration itself, through which a module-level declaration is reachable by
    `from m import name [as local]`, followed through re-exports to a fixed point. Same-name imports are not listed: they are
    already found by name matching. Only plain `from m import x` forms are followed (not `import m as k; k.x`, which the
    attribute token `x` already matches)."""
    if decl.get("scope") != "module":
        return set()
    reach = {(decl["file"], decl["name"])}
    resolved = [(r, resolve_module(files, r["file"], r["module"], r["level"])) for r in imports if r["orig"] is not None]
    grew = True
    while grew:
        grew = False
        for r, targets in resolved:
            if any((t, r["orig"]) in reach for t in targets) and (r["file"], r["local"]) not in reach:
                reach.add((r["file"], r["local"]))
                grew = True
    return {p for p in reach if p[1] != decl["name"]}


def candidate_sites(
    decl: Mapping[str, Any],
    index: RepoIndex,
    imports: Sequence[Mapping[str, Any]] = (),
    files: Collection[str] = (),
) -> dict[str, Any]:
    """Candidates for `decl`: `{sym_id, k, over_cap, scoped, pruned_out_of_scope, alias_sites, sites}`, sites sorted by file,
    line, column. `pruned_out_of_scope` counts name-matching sites cut by scope pruning; `alias_sites` counts sites added
    through `from m import name as local` aliases (`imports` come from `py_imports`, `files` is the repository file list).

    A declaration whose `scope` is a line span only has candidates inside that span of its own file. The declaration's own
    site is excluded. `over_cap` marks high-fan-out symbols (k above `MAX_CANDIDATES`): they are reported, not truncated."""
    scope = decl.get("scope")
    scoped = isinstance(scope, list)
    out: list[Mapping[str, Any]] = []
    pruned = 0
    for s in index.by_token.get(decl["name"], []):
        if _is_decl_site(s, decl):
            continue
        if scoped and not (s["file"] == decl["file"] and scope[0] <= s["line"] <= scope[1]):
            pruned += 1
            continue
        out.append(s)
    n_alias = 0
    for file, local in sorted(alias_names(decl, imports, files)) if imports else ():
        for s in index.by_token.get(local, []):
            if s["file"] == file:
                out.append(s)
                n_alias += 1
    out.sort(key=lambda s: (s["file"], s["line"], s["col_cp"]))
    return {
        "sym_id": decl["sym_id"],
        "k": len(out),
        "over_cap": len(out) > MAX_CANDIDATES,
        "scoped": scoped,
        "pruned_out_of_scope": pruned,
        "alias_sites": n_alias,
        "sites": out,
    }


def packet_id(seed: int, sym_id: str) -> str:
    """Opaque, reproducible packet identifier (a hash of the sampling seed and the symbol id)."""
    return hashlib.sha256(f"{seed}|{sym_id}".encode()).hexdigest()[:16]


LineReader = Callable[[str], Sequence[str]]


def _context(read_lines: LineReader, file: str, line: int, radius: int) -> list[dict[str, Any]]:
    lines = read_lines(file)
    lo, hi = max(1, line - radius), min(len(lines), line + radius)
    return [{"line": n, "text": lines[n - 1]} for n in range(lo, hi + 1)]


def packet(
    decl: Mapping[str, Any],
    sites: Sequence[Mapping[str, Any]],
    *,
    repo: str,
    sha: str,
    tree_hash: str,
    seed: int,
    read_lines: LineReader,
    context_lines: int = 2,
) -> dict[str, Any]:
    """Adjudication packet for one symbol. No stratum, probability, analyzer output or declaration kind is included."""

    def entry(s: Mapping[str, Any]) -> dict[str, Any]:
        return {
            "file": s["file"],
            "line": s["line"],
            "col_cp": s["col_cp"],
            "token": s["token"],
            "context": _context(read_lines, s["file"], s["line"], context_lines),
        }

    return {
        "format": PACKET_FORMAT,
        "packet_id": packet_id(seed, decl["sym_id"]),
        "repo": repo,
        "sha": sha,
        "tree_hash": tree_hash,
        "def": entry({"file": decl["file"], "line": decl["line"], "col_cp": decl["col_cp"], "token": decl["name"]}),
        "sites": [{**entry(s), "site_kind": s["kind"]} for s in sites],
    }


def site_key(file: str, line: int, col_cp: int) -> str:
    return f"{file}:{line}:{col_cp}"


def validate_response(pkt: Mapping[str, Any], response: Mapping[str, Any]) -> list[str]:
    """Problems with an adjudicator response (empty list = valid). Every site must carry exactly one known label, no site
    may be invented, `def_alternatives` must be locations from the same repository snapshot, and a rationale is required."""
    problems: list[str] = []
    if response.get("packet_id") != pkt["packet_id"]:
        problems.append("packet_id does not match")
    labels = response.get("labels")
    if not isinstance(labels, Mapping):
        return [*problems, "labels must be an object keyed by file:line:col"]
    expected = {site_key(s["file"], s["line"], s["col_cp"]) for s in pkt["sites"]}
    for key in sorted(expected - set(labels)):
        problems.append(f"missing label for {key}")
    for key in sorted(set(labels) - expected):
        problems.append(f"label for unknown site {key}")
    for key, value in labels.items():
        if value not in LABELS:
            problems.append(f"invalid label {value!r} for {key}")
    alts = response.get("def_alternatives", [])
    if not isinstance(alts, list) or not all(isinstance(a, str) for a in alts):
        problems.append("def_alternatives must be a list of file:line:col strings")
    rationale = response.get("rationale")
    if not isinstance(rationale, str) or not rationale.strip():
        problems.append("rationale is required")
    return problems
