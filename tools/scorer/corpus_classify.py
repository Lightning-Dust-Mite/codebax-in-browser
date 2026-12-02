"""Purely syntactic stratifier for corpus sampling (docs/corpus/SAMPLING-PLAN.md slice 4).

`classify` assigns each declaration ONE stratum by fixed precedence, rarest first, using only facts produced by
`corpus_py_facts` / `ts_facts` (declaration kind and flags, same-file name use, `__all__` / export-specifier sites). No
analyzer is consulted. A noisy stratifier is acceptable: inclusion probabilities are recorded for the stratum actually used,
so a misclassification costs efficiency, not unbiasedness. These strata are a sampling device, not the ADR-0004 reporting
categories (those are adjudicated domains).

Not decidable syntactically here, and therefore NOT strata (they are reported later as measured, adjudicated domains):
`path_alias` (needs tsconfig `paths` resolution), `nspkg` (needs the import-root layout), method override / interface
membership (needs the type hierarchy; only the `has_bases` flag of the owning class exists, and a member does not know its
owner), and Python constructor calls (a call site is not a declaration). TypeScript declarations carry no scope, so
`local` and `shadowed` are only decided for Python. `shadowed` means a function-local declaration whose name is also
bound at module level in the same file (a real hiding relationship); merely repeating a name, such as `self` in every
method, is not shadowing.
"""

from collections import Counter
from typing import Any

PRECEDENCE = (
    "nonbmp",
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


class FileContext:
    """Per-file facts the stratifier needs: exported names and names bound at module level."""

    def __init__(self, decls: list[dict[str, Any]], sites: list[dict[str, Any]]) -> None:
        self.exported: set[tuple[str, str]] = {(s["file"], s["token"]) for s in sites if s["kind"] in ("all_entry", "export_spec")}
        self.module_bound: set[tuple[str, str]] = {
            (d["file"], d["name"]) for d in decls if d.get("scope") == "module" and d["kind"] in ("variable", "function", "class", "import")
        }


def classify(decl: dict[str, Any], ctx: FileContext) -> str:
    """Stratum of one declaration (first match in `PRECEDENCE`)."""
    flags = set(decl["flags"])
    kind = decl["kind"]
    key = (decl["file"], decl["name"])
    if "nonbmp_line" in flags:
        return "nonbmp"
    if "overload" in flags:
        return "overload"
    if kind in IMPORT_KINDS and key in ctx.exported:
        return "reexport"
    if "decorated" in flags:
        return "decorated"
    if kind == "class":
        return "class"
    if kind in IMPORT_KINDS:
        return "imported"
    if isinstance(decl.get("scope"), list) and key in ctx.module_bound:
        return "shadowed"
    if kind in MEMBER_KINDS:
        return "member"
    if kind == "function":
        return "function"
    if kind in ("variable", "parameter") and isinstance(decl.get("scope"), list):
        return "local"
    if kind in MODULE_KINDS or kind == "parameter":
        return "module_binding"
    return "other"


def classify_all(decls: list[dict[str, Any]], sites: list[dict[str, Any]]) -> dict[str, str]:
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
