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
TypeScript alias closure (`import {x as h}`, default imports, re-exports; `ImportGraph` with `resolve_ts_module`) follows RELATIVE module
specifiers only (no `tsconfig` paths, packages or workspace packages), and constructor `as_class` / `as_init` handling is NOT done;
a reference reached only through an alias that is not followed is a missed candidate and biases recall upward. `import m as k; k.x` needs no
closure (the attribute token `x` already matches). Dynamic access (`getattr`, `__all__` string lookups beyond exact entries)
is out of scope for a candidate superset and must be disclosed.
High-fan-out symbols (more than `MAX_CANDIDATES`) are flagged, not truncated.
"""

import hashlib
import json
import posixpath
import re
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


_TS_EXTENSIONS = (".ts", ".tsx", ".d.ts", ".mts", ".cts")
_JS_TO_TS = {".js": (".ts", ".tsx", ".d.ts"), ".jsx": (".tsx",), ".mjs": (".mts", ".d.mts"), ".cjs": (".cts", ".d.cts")}


def resolve_ts_module(files: Collection[str], importer: str, spec: str) -> set[str]:
    """Repository files a RELATIVE TypeScript module specifier can refer to: `./x` as `x.ts`, `x.tsx`, `x.d.ts`, `x.mts`, `x.cts` or
    `x/index.*`, and an ESM-style `./x.js` as the matching `x.ts`. A bare specifier (a package, or a tsconfig `paths` alias) resolves
    to nothing: `paths` resolution is not implemented, so such references stay outside the candidate superset (reported, A6 item 6)."""
    if not spec.startswith("."):
        return set()
    stem = posixpath.normpath(posixpath.join(posixpath.dirname(importer), spec))
    if stem == ".":
        stem = ""  # the repository root itself: `.` or `./` from a root file, `..` from a one-deep file
    elif stem.startswith(".."):
        return set()
    wanted = {stem + ext for ext in _TS_EXTENSIONS} | {posixpath.join(stem, "index" + ext) for ext in _TS_EXTENSIONS}
    if stem.endswith(_TS_EXTENSIONS):
        wanted.add(stem)  # `./b.ts` / `./b.d.ts` (allowImportingTsExtensions)
    base, ext = posixpath.splitext(stem)
    if ext in _JS_TO_TS:
        wanted |= {base + e for e in _JS_TO_TS[ext]}
    file_set = files if isinstance(files, (set, frozenset)) else set(files)
    return {w for w in wanted if w in file_set}


class ImportGraph:
    """`from m import name [as local]` edges resolved once per repository: `(target file, imported name)` to the importers."""

    def __init__(
        self,
        imports: Sequence[Mapping[str, Any]],
        files: Collection[str],
        resolver: Callable[[Collection[str], str, str, int], set[str]] | None = None,
    ) -> None:
        resolve = resolver or resolve_module
        files = frozenset(files)  # one set for every specifier lookup
        self.importers: dict[tuple[str, str], list[tuple[str, str]]] = defaultdict(list)
        self.star_importers: dict[str, list[str]] = defaultdict(list)  # target file -> files doing `from target import *`
        cache: dict[tuple[str, str, int], set[str]] = {}
        for r in imports:
            if r["orig"] is None:
                continue
            key = (r["file"], r["module"], r.get("level", 0))
            if key not in cache:
                cache[key] = resolve(files, r["file"], r["module"], key[2])
            for target in cache[key]:
                if r["orig"] == "*":
                    self.star_importers[target].append(r["file"])
                else:
                    self.importers[(target, r["orig"])].append((r["file"], r["local"]))

    def alias_names(self, decl: Mapping[str, Any]) -> set[tuple[str, str]]:
        """`(file, local name)` pairs, other than the declaration itself, through which a module-level declaration is
        reachable by `from m import name [as local]` and `from m import *`, followed through re-exports. Same-name imports are
        not listed: they are already found by name matching. `import m as k; k.x` needs no closure (the attribute token `x`
        already matches)."""
        if decl.get("scope") != "module":
            return set()
        seeds = [(decl["file"], decl["name"])]
        if "default_export" in decl.get("flags", ()):
            seeds.append((decl["file"], "default"))  # `import X from "./m"` binds the default export under any local name
        seen = set(seeds)
        queue = list(seeds)
        while queue:
            file, name = queue.pop()
            hops = [*self.importers.get((file, name), ()), *((f, name) for f in self.star_importers.get(file, ()))]
            for hop in hops:
                if hop not in seen:
                    seen.add(hop)
                    queue.append(hop)
        return {p for p in seen if p[1] != decl["name"] and p[1] != "default"}


PRUNABLE_KINDS = frozenset({"variable", "import"})
UNPRUNABLE_FLAGS = frozenset({"nonlocal_decl", "parameter_property", "parameter_binding", "walrus", "class_body", "namespace_member"})


def prunable(decl: Mapping[str, Any]) -> bool:
    """Whether candidates may be cut to the declaration's own scope span. Plain local variables, local imports and plain
    parameters are cut. A parameter is also named at call sites outside its span by keyword (`f(a=1)`), so a parameter keeps
    every `kwarg` site of its name anywhere in the repository (`candidate_sites`); TypeScript has no keyword arguments, and its
    destructured parameters (`f({a: 1})`) and parameter properties are flagged and never cut. Not cut: `nonlocal`, TypeScript parameter
    properties and destructured parameters, walruses (which may bind outside the span they are found in), class-body
    imports and namespace members are visible outside the span that declares them, and classes, functions and their members are reachable
    from outside the function that contains them. Everything else keeps its full name-matching superset."""
    scope = decl.get("scope")
    kinds = PRUNABLE_KINDS | {"parameter"}
    return isinstance(scope, list) and decl["kind"] in kinds and not UNPRUNABLE_FLAGS & set(decl.get("flags", ()))


def candidate_sites(
    decl: Mapping[str, Any],
    index: RepoIndex,
    graph: ImportGraph | None = None,
) -> dict[str, Any]:
    """Candidates for `decl`: `{sym_id, k, over_cap, scoped, pruned_out_of_scope, alias_sites, sites}`, sites sorted by file,
    line, column. `pruned_out_of_scope` counts name-matching sites cut by scope pruning; `alias_sites` counts sites added
    through `from m import name as local` aliases (`graph` is built once per repository from `py_imports`).

    A prunable declaration (see `prunable`) only has candidates inside its scope span of its own file. The declaration's own
    site is excluded. `over_cap` marks high-fan-out symbols (k above `MAX_CANDIDATES`): they are reported, not truncated."""
    scoped = prunable(decl)
    span: list[int] | None = decl["scope"] if scoped else None
    out: list[Mapping[str, Any]] = []
    pruned = 0
    for s in index.by_token.get(decl["name"], []):
        if _is_decl_site(s, decl):
            continue
        keeps_kwarg = decl["kind"] == "parameter" and s["kind"] == "kwarg"  # `f(a=1)` names the parameter from outside
        if span is not None and not keeps_kwarg and not (s["file"] == decl["file"] and span[0] <= s["line"] <= span[1]):
            pruned += 1
            continue
        out.append(s)
    n_alias = 0
    for file, local in sorted(graph.alias_names(decl)) if graph is not None else ():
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
        "sites": [entry(s) for s in sites],
    }


def site_key(file: str, line: int, col_cp: int) -> str:
    return f"{file}:{line}:{col_cp}"


SITE_KEY = re.compile(r".+:[1-9][0-9]*:[0-9]+")


def _no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in pairs:
        if key in out:
            raise ValueError(f"duplicate key {key!r}")
        out[key] = value
    return out


def load_response(text: str) -> Any:
    """Parse a response, rejecting duplicate object keys (`json.loads` would silently keep the last of two conflicting labels)."""
    return json.loads(text, object_pairs_hook=_no_duplicate_keys)


def validate_response(pkt: Mapping[str, Any], response: Mapping[str, Any], known_sites: Collection[str] | None = None) -> list[str]:
    """Problems with an adjudicator response (empty list = valid). Every site must carry exactly one known label, no site
    may be invented, `def_alternatives` entries must be `file:line:col` strings (and, when `known_sites` is given, members of
    that snapshot site set), and a rationale is required. Duplicate keys are rejected by `load_response`, not here."""
    if not isinstance(response, Mapping):
        return ["response must be an object"]
    problems: list[str] = []
    if response.get("packet_id") != pkt["packet_id"]:
        problems.append("packet_id does not match")
    labels = response.get("labels")
    if not isinstance(labels, Mapping):
        return [*problems, "labels must be an object keyed by file:line:col"]
    expected = {site_key(s["file"], s["line"], s["col_cp"]) for s in pkt["sites"]}
    for key in sorted(expected - set(labels)):
        problems.append(f"missing label for {key}")
    for key in sorted(str(k) for k in set(labels) - expected):
        problems.append(f"label for unknown site {key}")
    for key, value in labels.items():
        if value not in LABELS:
            problems.append(f"invalid label {value!r} for {key}")
    alts = response.get("def_alternatives", [])
    if not isinstance(alts, list) or not all(isinstance(a, str) and SITE_KEY.fullmatch(a) for a in alts):
        problems.append("def_alternatives must be a list of file:line:col strings")
    elif known_sites is not None:
        problems += [f"def_alternatives entry {a} is not a site of this snapshot" for a in alts if a not in known_sites]
    rationale = response.get("rationale")
    if not isinstance(rationale, str) or not rationale.strip():
        problems.append("rationale is required")
    return problems
