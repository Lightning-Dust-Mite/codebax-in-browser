"""Corpus labels to scorer labels (docs/corpus/ADJUDICATION.md Part B, PROTOCOL.md A6 item 7).

Input: the merged per-packet records of `corpus_heldout_labels.merge_packet`. Output: `score.py` label symbols per repository
(`score.resolve` locates a site by file, line, token and the n-th whole-word match on that line, relative to one repository root).

Mapping: `target` becomes `refs`; `optional` becomes `optional_refs`; `not_target` is dropped, except the listed
`def_alternatives`, which carry over as accepted extra definitions. A `target` site listed in `constructor_sites` becomes
`optional_refs` (neutral): ADR-0004 row 26 counts a constructor call as a usage of the class but the class reading and the
`__init__` reading cannot yet be scored consistently (A6 item 7), so constructor sites leave pooled recall and precision.
Every constructor site that is labelled `target` or `optional` is also listed in `constructor_refs`, a SUBSET of `optional_refs`
(`report.py` counts it separately and raises when the subset rule is broken); a constructor site labelled `not_target` is in neither.
A record `kind` (the symbol kind, recorded by the corpus builder, never shown to the adjudicator) is passed through as the symbol
`kind` when present; the records of the current merges carry none, and then no `kind` is emitted and `report.py` says `unspecified`.
Alias-derived `optional` sites stay `optional_refs`: deriving `alias_refs` from import/export specifier syntax is DEFERRED
(A9). Nothing here reads a repository directly or runs an analyzer: source lines come from a caller-supplied reader.
"""

import re
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from typing import Any

ReadLine = Callable[[str, int], str]  # (file, 1-based line) -> the line text without its line break

# ticket CIB-23 negative test: a label set whose provenance is missing or names an analyzer must not enter the corpus.
PROVENANCE_METHODS = frozenset({"blind_adjudication"})

_IDENT = re.compile(r"[\w$]+")


def site_token(text: str, col_cp: int) -> str:
    """The identifier that starts at `col_cp` of `text`; ValueError when no identifier starts there."""
    match = _IDENT.match(text, col_cp)
    if match is None or (col_cp > 0 and re.match(r"[\w$]", text[col_cp - 1])):
        raise ValueError(f"no identifier starts at column {col_cp}: {text!r}")
    return match.group(0)


def locator(read_line: ReadLine, site: str) -> dict[str, Any]:
    """The `score.resolve` locator of a `file:line:col_cp` site: file, line, token and the index among whole-word matches."""
    file, line_s, col_s = site.rsplit(":", 2)
    line, col = int(line_s), int(col_s)
    text = read_line(file, line)
    token = site_token(text, col)
    starts = [m.start() for m in re.finditer(r"(?<![\w$])" + re.escape(token) + r"(?![\w$])", text)]
    if col not in starts:
        raise ValueError(f"{site}: token {token!r} not found as a whole word at that column")
    return {"file": file, "line": line, "token": token, "nth": starts.index(col)}


def to_scorer_symbol(record: Mapping[str, Any], read_line: ReadLine, lang: str, split: str = "heldout") -> dict[str, Any]:
    """One scorer label symbol for a merged packet record. `lang` is the scorer's language tag (`py` or `ts`)."""
    labels: Mapping[str, str] = record["labels"]
    constructors = set(record.get("constructor_sites", []))
    alternatives = set(record.get("def_alternatives", []))
    clash = sorted(site for site in alternatives if labels.get(site) != "not_target")
    if clash:
        raise ValueError(f"packet {record['packet_id']}: def_alternatives must be labelled not_target: {clash}")
    refs = [s for s, label in labels.items() if label == "target" and s not in constructors]
    optional = [s for s, label in labels.items() if label == "optional" or (label == "target" and s in constructors)]
    constructor_refs = [s for s in labels if s in constructors and labels[s] in ("target", "optional")]
    d = record["def"]
    symbol: dict[str, Any] = {
        "id": record["packet_id"],
        "lang": lang,
        "split": split,
        "def": locator(read_line, f"{d['file']}:{d['line']}:{d['col_cp']}"),
        "refs": [locator(read_line, s) for s in sorted(refs)],
        "provenance": {"method": "blind_adjudication", "passes": record["passes"]},
    }
    kind = record.get("kind")
    if kind is not None:
        if not isinstance(kind, str) or not kind:
            raise ValueError(f"packet {record['packet_id']}: kind must be a non-empty string, got {kind!r}")
        symbol["kind"] = kind
    if optional:
        symbol["optional_refs"] = [locator(read_line, s) for s in sorted(optional)]
    if constructor_refs:
        symbol["constructor_refs"] = [locator(read_line, s) for s in sorted(constructor_refs)]
    if alternatives:
        symbol["def_alternatives"] = [locator(read_line, s) for s in sorted(alternatives)]
    return symbol


def validate_provenance(labels: Mapping[str, Any]) -> None:
    """Fail loudly unless every symbol records a non-analyzer provenance (method in PROVENANCE_METHODS, positive integer passes)."""
    for sym in labels["symbols"]:
        sid = sym["id"]
        prov = sym.get("provenance")
        if not isinstance(prov, Mapping):
            raise ValueError(f"{sid}: provenance is required")
        if prov.get("method") not in PROVENANCE_METHODS:
            raise ValueError(f"{sid}: provenance method must be one of {sorted(PROVENANCE_METHODS)}, got {prov.get('method')!r}")
        passes = prov.get("passes")
        if not isinstance(passes, int) or isinstance(passes, bool) or passes < 1:
            raise ValueError(f"{sid}: provenance passes must be a positive integer, got {passes!r}")


def to_scorer_labels(
    records: Sequence[Mapping[str, Any]],
    read_line_for: Callable[[str, str], ReadLine],
    lang: str,
    split: str = "heldout",
) -> dict[str, dict[str, Any]]:
    """Scorer labels grouped by `repo` (each group scores against that repository's tree): `{repo: {"symbols": [...]}}`.

    `read_line_for(repo, sha)` returns the line reader for that pinned tree."""
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for record in records:
        reader = read_line_for(record["repo"], record["sha"])
        grouped[record["repo"]].append(to_scorer_symbol(record, reader, lang, split))
    out = {repo: {"symbols": symbols} for repo, symbols in sorted(grouped.items())}
    for labels in out.values():
        validate_provenance(labels)
    return out
