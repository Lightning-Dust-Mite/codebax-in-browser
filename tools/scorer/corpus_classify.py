"""Purely syntactic stratifier for corpus sampling (docs/corpus/SAMPLING-PLAN.md slice 4).

`classify` assigns each declaration ONE stratum by fixed precedence, rarest first, using only facts produced by
`corpus_py_facts` / `ts_facts` (declaration kind and flags, same-file name use, `__all__` / export-specifier sites). No
analyzer is consulted. A noisy stratifier is acceptable: inclusion probabilities are recorded for the stratum actually used,
so a misclassification costs efficiency, not unbiasedness. These strata are a sampling device, not the ADR-0004 reporting
categories (those are adjudicated domains).

Not decidable syntactically here, and therefore NOT strata (they are reported later as measured, adjudicated domains):
`path_alias` (needs tsconfig `paths` resolution), `nspkg` (needs the import-root layout), method override / interface
membership (needs the type hierarchy; only the `has_bases` flag of the owning class exists, and a member does not know its
owner), and Python constructor calls (a call site is not a declaration).

`local` is a declaration whose `scope` is a line span (an enclosing function, comprehension or, in TypeScript, block).
`shadowed` is a local whose name is also bound at module level in the same file (throwaway `for` targets do not count) or
in a strictly enclosing local scope of the same file; merely repeating a name, such as `self` in every method, is not
shadowing. Class-scope attributes hiding a module name are not detected. `reexport` covers kind `reexport`, names in
`__all__` / export specifiers, `x as x` imports and relative imports in `__init__.py`; an export specifier is matched by
name only, so `export { x as y }` can also mark an unrelated import called `y` (known imprecision). `other` is a defensive
fallback that no current producer reaches. `type_level` is a parameter of a function type, call or method signature or
index signature: it binds nothing and has no references, so it is kept out of the other strata (frame decision in slice 7).
`bodyless_parameter` is a parameter of an overload signature, `declare`d or abstract function; `object_property` is a TypeScript
object-literal property. Both are reported as their own strata and left out of the pooled frame (A5 item 6, A6).
"""

from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

PRECEDENCE = (
    "nonbmp",
    "type_level",
    "bodyless_parameter",
    "object_property",
    "overload",
    "reexport",
    "decorated",
    "class",
    "imported",
    "shadowed",
    "member",
    "function",
    "local",
    "module_binding",
    "other",
)
MEMBER_KINDS = {"method", "property", "attribute", "object_property", "enum_member"}
MODULE_KINDS = {"variable", "interface", "type", "enum", "namespace", "type_parameter"}
IMPORT_KINDS = {"import", "reexport"}
LEXICAL_KINDS = {"variable", "parameter", "function", "class", "import"}  # bindings that can hide another binding


class FileContext:
    """Per-file facts the stratifier needs: exported names, module-level bindings and enclosing-scope shadowing."""

    def __init__(self, decls: Sequence[Mapping[str, Any]], sites: Sequence[Mapping[str, Any]]) -> None:
        self.exported: set[tuple[str, str]] = {(s["file"], s["token"]) for s in sites if s["kind"] in ("all_entry", "export_spec")}
        self.module_bound: set[tuple[str, str]] = {
            (d["file"], d["name"])
            for d in decls
            if d.get("scope") == "module" and d["kind"] in LEXICAL_KINDS and "loop_target" not in d["flags"]
        }
        spans: dict[tuple[str, str], set[tuple[int, int]]] = {}
        for d in decls:
            scope = d.get("scope")
            if isinstance(scope, list) and d["kind"] in LEXICAL_KINDS:
                spans.setdefault((d["file"], d["name"]), set()).add((scope[0], scope[1]))
        self.enclosed: set[tuple[str, str, int, int]] = set()
        for (file, name), group in spans.items():
            open_ends: list[int] = []  # ends of the spans that contain the current one (stack, innermost last)
            for start, end in sorted(group, key=lambda t: (t[0], -t[1])):
                # Pop spans that ended before this one starts, or that only partly overlap it (touching on one line).
                while open_ends and (open_ends[-1] < start or end > open_ends[-1]):
                    open_ends.pop()
                if open_ends:
                    self.enclosed.add((file, name, start, end))
                open_ends.append(end)


def classify(decl: Mapping[str, Any], ctx: FileContext) -> str:
    """Stratum of one declaration (first match in `PRECEDENCE`)."""
    flags = set(decl["flags"])
    kind = decl["kind"]
    key = (decl["file"], decl["name"])
    scope = decl.get("scope")
    if "nonbmp_line" in flags:
        return "nonbmp"
    if "type_level" in flags:
        return "type_level"
    if "bodyless_parameter" in flags:
        return "bodyless_parameter"
    if kind == "object_property":
        return "object_property"
    if "overload" in flags:
        return "overload"
    if kind == "reexport" or (
        kind == "import"
        and (key in ctx.exported or "alias_same" in flags or ("relative" in flags and decl["file"].rsplit("/", 1)[-1] == "__init__.py"))
    ):
        return "reexport"
    if "decorated" in flags:
        return "decorated"
    if kind == "class":
        return "class"
    if kind in IMPORT_KINDS:
        return "imported"
    if isinstance(scope, list) and kind in LEXICAL_KINDS and (key in ctx.module_bound or (*key, scope[0], scope[1]) in ctx.enclosed):
        return "shadowed"
    if kind in MEMBER_KINDS or "parameter_property" in flags:
        return "member"
    if kind == "function":
        return "function"
    if kind in ("variable", "parameter") and isinstance(scope, list):
        return "local"
    if kind in MODULE_KINDS or kind == "parameter":
        return "module_binding"
    return "other"


def classify_all(decls: Sequence[Mapping[str, Any]], sites: Sequence[Mapping[str, Any]]) -> dict[str, str]:
    """`sym_id -> stratum` for every declaration; raises on duplicate `sym_id` (it must identify one declaration)."""
    ctx = FileContext(decls, sites)
    out: dict[str, str] = {}
    for d in decls:
        if d["sym_id"] in out:
            raise ValueError(f"duplicate sym_id {d['sym_id']!r}")
        out[d["sym_id"]] = classify(d, ctx)
    return out


def stratum_counts(strata: dict[str, str]) -> dict[str, int]:
    """Counts in `PRECEDENCE` order, including empty strata, so a missing stratum is visible rather than absent."""
    counts = Counter(strata.values())
    unknown = set(counts) - set(PRECEDENCE)
    if unknown:
        raise ValueError(f"unknown strata {sorted(unknown)}")
    return {name: counts.get(name, 0) for name in PRECEDENCE}
