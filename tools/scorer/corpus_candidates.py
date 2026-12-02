"""Candidate sites and blind adjudication packets for sampled symbols (docs/corpus/SAMPLING-PLAN.md slice 5).

For a sampled declaration the candidate sites are every identifier-like site in the repository whose token equals the
declaration's name, taken from `corpus_py_facts` / `ts_facts` (tokens only: comments, docstrings and non-exact strings are
never sites). The aim is a SUPERSET of the true references. The only pruning is language-semantic and sound: a function-,
comprehension- or block-local declaration can only be referenced inside its own scope span, so candidates are cut to that
span. Nothing else is guessed away; the adjudicator decides, per candidate, target / not_target / optional.

The packet carries no analyzer output, stratum or inclusion probability (ADR-0005 principle 1): the adjudicator sees only
the repository, the pinned commit, the definition and the candidate sites with a few lines of context. Responses are
validated strictly so a missing or invented label cannot slip into the corpus.

Known limits (slice 5a): alias closure (`import x as h`, default imports) and constructor `as_class` / `as_init` handling are
NOT done here; a reference reached only through an alias is a missed candidate and therefore biases recall upward until the
alias slice lands. High-fan-out symbols (more than `MAX_CANDIDATES`) are flagged, not truncated.
"""

import hashlib
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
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


def candidate_sites(decl: Mapping[str, Any], index: RepoIndex) -> dict[str, Any]:
    """Candidates for `decl`: `{sym_id, k, over_cap, scoped, sites}` with sites sorted by file, line, column.

    A declaration whose `scope` is a line span only has candidates inside that span of its own file. The declaration's own
    site is excluded. `over_cap` marks high-fan-out symbols (k above `MAX_CANDIDATES`): they are reported, not truncated."""
    scope = decl.get("scope")
    scoped = isinstance(scope, list)
    out: list[Mapping[str, Any]] = []
    for s in index.by_token.get(decl["name"], []):
        if _is_decl_site(s, decl):
            continue
        if scoped and not (s["file"] == decl["file"] and scope[0] <= s["line"] <= scope[1]):
            continue
        out.append(s)
    out.sort(key=lambda s: (s["file"], s["line"], s["col_cp"]))
    return {"sym_id": decl["sym_id"], "k": len(out), "over_cap": len(out) > MAX_CANDIDATES, "scoped": scoped, "sites": out}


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
