"""Engine output to scorer results (CIB-23, Gate B heldout harness: the adapter between an engine and `score.py`).

An engine answers two questions at a position: where is the definition (`definitions`), and where are the references
(`references`). Engines speak LSP positions: 1-based line, 0-based column in UTF-16 code units. `score.py` speaks
`file:line:col` with the column in Unicode code points (1-based line). `collect_results` queries an engine for every
labelled occurrence of every selected symbol and returns the `results.json` mapping `score.score` reads.

Nothing here runs an engine, reads a clock or touches the network: the engine is passed in. The labels are read only to learn
which positions to ask about; the engine never sees them.

Fake engines are NOT accuracy evidence. `ScriptedEngine` replays canned answers so the plumbing can be unit-tested in hosted CI;
its id must start with `FAKE:` and `report_run_evidence_id` refuses to attach run evidence to it, so a report built from a
fake run stays NOT_VERIFIED (`report.build_report` labels numbers NOT_VERIFIED without a `run_evidence_id`). Gate B stays
NOT_RUN until the real engine runs over the heldout snapshots.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from lsp_eval import from_u16, u16
from score import SPLITS, resolve

FAKE_PREFIX = "FAKE:"
# A location outside the scored root (typeshed, libraries) scores as wrong instead of aborting the run. This covers out-of-root paths
# only: a missing in-root file or an out-of-range line fails loudly by design.
EXTERNAL_PREFIX = "EXTERNAL:"


@dataclass(frozen=True)
class EngineLocation:
    """A position in engine terms: `file` relative to the scored root, 1-based `line`, 0-based UTF-16 `character`."""

    file: str
    line: int
    character: int


class Engine(Protocol):
    engine_id: str
    is_fake: bool

    def definitions(self, at: EngineLocation) -> Sequence[EngineLocation] | None:
        """Definition locations of the symbol at `at`; None or empty means the engine abstains."""
        ...

    def references(self, at: EngineLocation) -> Sequence[EngineLocation] | None:
        """Reference locations (declaration excluded) of the symbol at `at`; None means the engine did not answer."""
        ...


def _line_text(root: Path, file: str, line: int) -> str:
    lines = (root / file).read_text(encoding="utf-8").split("\n")
    if not 1 <= line <= len(lines):
        raise ValueError(f"{file}:{line}: line is outside the file ({len(lines)} lines)")
    return lines[line - 1].rstrip("\r")


def to_engine_location(root: Path, site: str) -> EngineLocation:
    """A scorer `file:line:col_cp` site as the engine position (UTF-16 column) to query."""
    file, line_s, col_s = site.rsplit(":", 2)
    line = int(line_s)
    return EngineLocation(file, line, u16(_line_text(root, file, line), int(col_s)))


def to_site(root: Path, loc: EngineLocation) -> str:
    """An engine location as a scorer `file:line:col_cp` site; a file outside `root` becomes `EXTERNAL:<file>:<line>:<col>`."""
    resolved = (root / loc.file).resolve()
    if resolved != root.resolve() and root.resolve() not in resolved.parents:
        return f"{EXTERNAL_PREFIX}{loc.file}:{loc.line}:{loc.character}"
    return f"{loc.file}:{loc.line}:{from_u16(_line_text(root, loc.file, loc.line), loc.character)}"


def _definition_answer(root: Path, found: Sequence[EngineLocation] | None) -> str | list[str] | None:
    if not found:
        return None
    sites = list(dict.fromkeys(to_site(root, loc) for loc in found))
    return sites[0] if len(sites) == 1 else sites


def symbol_result(root: Path, sym: Mapping[str, Any], engine: Engine) -> dict[str, Any]:
    """The `{"definitions", "references"}` entry of one label symbol.

    Definitions are asked at the declaration (so `decl_echo_correct` is measurable), every `refs` site and every `alias_refs` site;
    references are asked once, at the declaration."""
    decl = resolve(root, sym["def"])
    occurrences = [decl, *(resolve(root, r) for r in sym["refs"]), *(resolve(root, r) for r in sym.get("alias_refs", []))]
    definitions = {o: _definition_answer(root, engine.definitions(to_engine_location(root, o))) for o in occurrences}
    refs = engine.references(to_engine_location(root, decl))
    return {"definitions": definitions, "references": None if refs is None else [to_site(root, r) for r in refs]}


def collect_results(
    root: Path,
    labels: Mapping[str, Any],
    engine: Engine,
    split: str | None = None,
    lang: str | None = None,
) -> dict[str, dict[str, Any]]:
    """`results.json` for `score.score(root, labels, results, split, lang)`: one entry per selected label symbol."""
    if split is not None and split not in SPLITS:
        raise ValueError(f"unknown split {split!r}")
    return {
        sym["id"]: symbol_result(root, sym, engine)
        for sym in labels["symbols"]
        if (split is None or sym["split"] == split) and (lang is None or sym["lang"] == lang)
    }


class ScriptedEngine:
    """A fake engine replaying canned answers keyed by `(file, line, character)`. NOT accuracy evidence; for plumbing tests only.

    An unscripted query abstains (definitions) or is unanswered (references), as an engine that knows nothing would."""

    is_fake = True

    def __init__(
        self,
        engine_id: str,
        definitions: Mapping[tuple[str, int, int], Sequence[EngineLocation] | None],
        references: Mapping[tuple[str, int, int], Sequence[EngineLocation] | None],
    ) -> None:
        if not engine_id.startswith(FAKE_PREFIX):
            raise ValueError(f"a fake engine id must start with {FAKE_PREFIX!r}, got {engine_id!r}")
        self.engine_id = engine_id
        self._definitions = definitions
        self._references = references

    def definitions(self, at: EngineLocation) -> Sequence[EngineLocation] | None:
        return self._definitions.get((at.file, at.line, at.character))

    def references(self, at: EngineLocation) -> Sequence[EngineLocation] | None:
        return self._references.get((at.file, at.line, at.character))


def report_run_evidence_id(engine: Engine, run_evidence_id: str | None) -> str | None:
    """The `run_evidence_id` to pass to `report.build_report`: refused for a fake engine, so its report stays NOT_VERIFIED."""
    declared = getattr(engine, "is_fake", None)
    if not isinstance(declared, bool):
        raise ValueError(f"{engine.engine_id}: is_fake must be a bool, got {declared!r}")
    if (declared or engine.engine_id.startswith(FAKE_PREFIX)) and run_evidence_id:
        raise ValueError(f"{engine.engine_id}: a fake engine run is not accuracy evidence and cannot carry a run_evidence_id")
    return run_evidence_id or None
