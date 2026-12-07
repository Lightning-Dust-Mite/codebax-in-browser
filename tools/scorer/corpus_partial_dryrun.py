"""SYNTHETIC dry run of the partial-bucket pipeline (split -> draw -> blind labels -> scorer). NOT A GATE B RESULT.

Everything here is constructed: synthetic repositories, synthetic sites, a fabricated engine and fabricated labels. It only shows that
the code path runs end to end and that the scorer refuses to turn constructed data into a verdict.
Output: `corpus/partial/synthetic-dry-run.json`.
Fully deterministic (hash-derived choices, no randomness, no clock, no network).
"""

import hashlib
import json
from typing import Any

from corpus_partial_sample import SYNTHETIC_FAMILIES, draw
from corpus_partial_score import describe_fixture_stratum, evaluate_partial
from corpus_partial_split import assign

BANNER = "SYNTHETIC DRY RUN: constructed data, NOT a Gate B result; supports no accuracy claim. Gate B partial bucket stays NOT_VERIFIED."


def _h(*parts: object) -> int:
    return int(hashlib.sha256("|".join(map(str, parts)).encode()).hexdigest()[:8], 16)


def run() -> dict[str, Any]:
    repos = [f"synthetic/dryrun{i:02d}" for i in range(12)]
    split = assign([{"repo": r} for r in repos])
    sites = []
    for r in repos:
        for kind, n in (("ident", 140), ("import_spec", 30), ("attr", 40)):
            for i in range(n):
                sites.append({"repo": r, "file": f"src/{kind}.ts", "line": i + 1, "col_cp": 2, "kind": kind, "token": "x"})
    sample = draw(sites, split, synthetic=True)
    outcomes: dict[str, Any] = {}
    labels: dict[str, Any] = {}
    for s in sample["sites"]:
        sid = s["site_id"]
        if s["kind"] == "attr" or _h("abstain", sid) % 10 == 0:  # fabricated engine: member accesses and ~10% of the rest abstain
            outcomes[sid] = {"served": False, "target": None}
            continue
        target = {"file": f"{s['repo']}/decl{_h('t', sid) % 150}.ts", "line": 1, "col_cp": 0}
        outcomes[sid] = {"served": True, "target": target}
        wrong = _h("wrong", sid) % 97 == 0  # fabricated labels disagree with the fabricated engine on ~1%
        labels[sid] = {
            "site_id": sid,
            "split_digest": split["split_digest"],
            "truth": "definition",
            "def_file": target["file"],
            "def_line": 2 if wrong else 1,
            "def_col_cp": 0,
            "provenance": {"method": "blind_adjudication", "passes": 1, "blind": True, "real_base_config": True, "synthetic": True},
        }
    result = evaluate_partial(sample, outcomes, labels, split, dry_run=True)
    fixture_sites, fixture_out, fixture_labels = [], {}, {}
    for fam in SYNTHETIC_FAMILIES:
        for i in range(6):
            sid = f"synthetic/fixture-{fam}@a.ts:{i + 1}:0"
            fixture_sites.append({"repo": f"synthetic/fixture-{fam}", "site_id": sid, "family": fam})
            served = (i + len(fam)) % 3 != 0
            fixture_out[sid] = {"served": served, "target": {"file": "d.ts", "line": 1, "col_cp": 0} if served else None}
            if served:
                fixture_labels[sid] = {**labels[next(iter(labels))], "site_id": sid, "def_line": 1}
    stratum = describe_fixture_stratum(fixture_sites, fixture_out, fixture_labels, split["split_digest"])
    return {"banner": BANNER, "synthetic": True, "split": split, "heldout_stand_in": result, "fixture_stratum": stratum}


def main() -> None:
    print(json.dumps(run(), indent=1, sort_keys=True))


if __name__ == "__main__":
    main()
