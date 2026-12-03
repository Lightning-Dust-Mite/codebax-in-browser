"""Turn the text of GitHub's native "symbols" side panel into scorer predictions (CIB-21, ADR-0001 falsifier 1).

The panel (read from a public page with no login, see benchmarks/mvp0/github_native_probe.mjs) is plain text:

    All symbols / <kind> / <symbol> / DefinitionSearch / <scope> / <line> / <code> ...
    <N> ReferencesSearch (or "1 ReferenceSearch" for a single reference) / <scope> / <line> / <code> ... / Search for this symbol

It carries line numbers and line text only, never columns or a file path outside "In this file". This module
parses it and maps it onto the scorer's PRED shape ("file:line:col" strings, columns 0-based code points):

- No Definition section -> None (abstain), as the native panel does for an import site.
- Any scope other than "In this file" -> None, because no file path is shown and guessing one would flatter native.
- A definition line where the symbol name is not one unambiguous token -> None (abstain, never a guess).
- References are name-based: every whole-token occurrence of the symbol name on each listed line is reported, so
  docstring and same-name hits count against native precision exactly as the scorer's rules intend.
"""

import re
from dataclasses import dataclass, field

LRM = "‎"
SCOPE_THIS_FILE = "In this file"
_REF_HEADER = re.compile(r"^(\d+) References?Search$")
_ENTRY_LINE = re.compile(r"^\d+$")


@dataclass(frozen=True)
class PanelEntry:
    line: int
    text: str


@dataclass
class Panel:
    symbol: str | None = None
    kind: str | None = None
    definition_scope: str | None = None
    definitions: list[PanelEntry] = field(default_factory=list)
    reference_scope: str | None = None
    reference_count: int | None = None
    references: list[PanelEntry] = field(default_factory=list)


def _clean(s: str) -> str:
    return s.replace(LRM, "").strip()


def _read_entries(lines: list[str], i: int) -> tuple[list[PanelEntry], int]:
    """Read (line number, code text) pairs from index i until a section boundary."""
    out: list[PanelEntry] = []
    while i < len(lines) and _ENTRY_LINE.match(lines[i]):
        number = int(lines[i])
        i += 1
        # A code line is any text up to the next bare line number or section header; code may itself be empty or
        # numeric-looking, which the panel does not distinguish, so a bare number always starts a new entry.
        chunk: list[str] = []
        while i < len(lines) and not _ENTRY_LINE.match(lines[i]) and not _is_boundary(lines[i]):
            chunk.append(lines[i])
            i += 1
        out.append(PanelEntry(number, "\n".join(chunk)))
    return out, i


def _is_boundary(line: str) -> bool:
    return bool(_REF_HEADER.match(line)) or line == "Search for this symbol" or line == "DefinitionSearch"


def parse_panel(text: str) -> Panel:
    """Parse panel text; raise ValueError if it is not a symbols panel (never a silent empty result)."""
    lines = text.split("\n")
    if not lines or lines[0].strip() != "All symbols":
        raise ValueError("not a GitHub symbols panel: missing 'All symbols' header")
    panel = Panel()
    i = 1
    header: list[str] = []
    while i < len(lines) and lines[i] != "DefinitionSearch" and not _REF_HEADER.match(lines[i]):
        if lines[i] == "Search for this symbol":
            break
        header.append(_clean(lines[i]))
        i += 1
    header = [h for h in header if h]
    if not header or len(header) > 2:
        raise ValueError(f"unexpected symbols panel header lines: {header!r}")
    panel.symbol = header[-1]
    panel.kind = header[0] if len(header) == 2 else None
    if i < len(lines) and lines[i] == "DefinitionSearch":
        i += 1
        if i < len(lines):
            panel.definition_scope = _clean(lines[i])
            i += 1
        panel.definitions, i = _read_entries(lines, i)
    if i < len(lines) and (m := _REF_HEADER.match(lines[i])):
        panel.reference_count = int(m.group(1))
        i += 1
        if i < len(lines):
            panel.reference_scope = _clean(lines[i])
            i += 1
        panel.references, i = _read_entries(lines, i)
        if len(panel.references) != panel.reference_count:
            raise ValueError(f"panel declares {panel.reference_count} references but {len(panel.references)} entries parsed")
    return panel


def short_name(symbol: str) -> str:
    """'Signal.__init__' -> '__init__' (the token that appears at the use site)."""
    return symbol.rsplit(".", 1)[-1]


def _columns(text: str, name: str) -> list[int]:
    pattern = r"(?<![\w$])" + re.escape(name) + r"(?![\w$])"
    return [m.start() for m in re.finditer(pattern, text)]


def definition_pred(panel: Panel, file: str) -> str | list[str] | None:
    """Scorer PRED for a definition query made from `file`; None means abstained."""
    if not panel.definitions or panel.definition_scope != SCOPE_THIS_FILE or panel.symbol is None:
        return None
    name = short_name(panel.symbol)
    cands: list[str] = []
    for entry in panel.definitions:
        if "\n" in entry.text:  # a column would be relative to a later line, not the numbered one
            return None
        cols = _columns(entry.text, name)
        if len(cols) != 1:
            return None
        cands.append(f"{file}:{entry.line}:{cols[0]}")
    return cands[0] if len(cands) == 1 else cands


def references_pred(panel: Panel, file: str) -> list[str] | None:
    """Scorer references list (name-based), or None when the panel gave no usable reference section."""
    if panel.reference_count is None or panel.reference_scope != SCOPE_THIS_FILE or panel.symbol is None:
        return None
    if any("\n" in e.text for e in panel.references):  # same reason as definition_pred: abstain, never mis-column
        return None
    name = short_name(panel.symbol)
    return [f"{file}:{e.line}:{c}" for e in panel.references for c in _columns(e.text, name)]
