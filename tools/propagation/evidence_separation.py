"""Evidence separation for the official CIB-42 rows (CIB-158, DESIGN-NOTE section 12 item 10; offline, pure).

Rows 42-5, 42-7 and 42-9 are only ever satisfied by an OFFICIAL run: a real run under an authorized, active pin.
A CI pass, a fixture, a shadow plan, a Decision N record or any other source is never a result for those rows, whatever it says.
`accept` returns one status for one claimed result and never records, writes or promotes anything: the caller may only store a PASS
this function returned.

Statuses (never collapsed): PASS, NOT_RUN (no official run), NOT_VERIFIED (an official run claimed but not proven), FAIL (an official
run that failed; a failure is never downgraded). Standard library only; no I/O.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, NamedTuple

OFFICIAL_ROWS = frozenset({"42-5", "42-7", "42-9"})
OFFICIAL_SOURCE = "official-run"
# sources that may never satisfy an official row, named so a reader sees why; anything not OFFICIAL_SOURCE is refused the same way
NEVER_OFFICIAL = frozenset({"ci", "fixture", "shadow", "decision-n", "synthetic", "unit-test"})

PASS = "PASS"
FAIL = "FAIL"
NOT_RUN = "NOT_RUN"
NOT_VERIFIED = "NOT_VERIFIED"
STATUSES = (PASS, FAIL, NOT_RUN, NOT_VERIFIED)


class Verdict(NamedTuple):
    status: str
    reason: str


def accept(row: object, evidence: object) -> Verdict:
    """The status one claimed result may carry for `row`.

    `evidence` is a mapping: row (the row it proves), source, result ("pass"/"fail"), pin_active (bool), run_id (non-empty str). All text
    fields must be exactly `str`; the function validates shape and cannot prove a run happened: the caller takes the record from an
    authenticated source.
    A row outside OFFICIAL_ROWS is not this function's business and is NOT_VERIFIED, never PASS."""
    try:
        if type(row) is not str or row not in OFFICIAL_ROWS:  # exact str: a subclass can forge __eq__ and __hash__
            return Verdict(NOT_VERIFIED, "the row is not an official CIB-42 row")
        if not isinstance(evidence, Mapping):
            return Verdict(NOT_RUN, "no evidence record")
        source = evidence.get("source")
        if type(source) is not str or source != OFFICIAL_SOURCE:  # exact str everywhere below: a subclass could forge == and !=
            kind = source if type(source) is str and source in NEVER_OFFICIAL else "an unrecognised source"
            return Verdict(NOT_RUN, f"{kind} is never a result for {row}: only an official run under an authorized pin counts")
        bound = evidence.get("row")
        if type(bound) is not str or bound != row:  # one record proves one row: never re-used for another
            return Verdict(NOT_RUN, f"the evidence is not bound to row {row}")
        if evidence.get("pin_active") is not True:
            return Verdict(NOT_RUN, "no authorized active pin: an official run has not happened")
        run_id = evidence.get("run_id")
        if type(run_id) is not str or not run_id.strip():
            return Verdict(NOT_VERIFIED, "an official run is claimed without a run id")
        result = evidence.get("result")
        if type(result) is not str:
            return Verdict(NOT_VERIFIED, "the official run has no recognisable result")
        if result == "fail":
            return Verdict(FAIL, "the official run failed")  # a core failure is never downgraded
        if result != "pass":
            return Verdict(NOT_VERIFIED, "the official run has no recognisable result")
        return Verdict(PASS, "an official run under an authorized pin passed")
    except Exception as e:  # noqa: BLE001 - a malformed record is never a pass
        return Verdict(NOT_VERIFIED, f"the evidence could not be read ({type(e).__name__})")


def only_official_results(rows: Mapping[str, Any]) -> dict[str, Verdict]:
    """Verdicts for a claimed {row: evidence} map, one per official row; a row with no entry is NOT_RUN."""
    if not isinstance(rows, Mapping):
        return {row: Verdict(NOT_RUN, "no evidence map") for row in sorted(OFFICIAL_ROWS)}
    return {row: accept(row, rows.get(row)) for row in sorted(OFFICIAL_ROWS)}
