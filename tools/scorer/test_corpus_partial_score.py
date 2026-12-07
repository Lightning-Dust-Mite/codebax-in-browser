import unittest
from typing import Any

from corpus_partial_sample import draw
from corpus_partial_score import (
    NOT_RUN_REFERENCES,
    SYNTHETIC_VERDICT,
    describe_fixture_stratum,
    evaluate_partial,
    judge,
)
from corpus_partial_split import assign

REPOS = [f"org/repo{i}" for i in range(12)]
SPLIT: dict[str, Any] = {**assign([{"repo": r} for r in REPOS]), "labelling_allowed": True}
HELDOUT = sorted(r for r, s in SPLIT["assignments"].items() if s == "heldout")
DIGEST = SPLIT["split_digest"]


def label(
    sid: str, line: int, *, truth: str = "definition", file: str = "d.ts", synthetic: bool = False, digest: str = DIGEST
) -> dict[str, Any]:
    prov: dict[str, Any] = {"method": "blind_adjudication", "passes": 2, "blind": True, "real_base_config": True}
    if synthetic:
        prov["synthetic"] = True
    return {"site_id": sid, "split_digest": digest, "truth": truth, "def_file": file, "def_line": line, "def_col_cp": 0, "provenance": prov}


def build(per_repo: int = 60, *, repos: list[str] = HELDOUT, split: dict[str, Any] = SPLIT, synthetic: bool = False) -> dict[str, Any]:
    """All sites served and correct, one distinct target per site."""
    sites = []
    outcomes: dict[str, Any] = {}
    labels: dict[str, Any] = {}
    for r in repos:
        for i in range(per_repo):
            site = {"repo": r, "file": "src/a.ts", "line": i + 1, "col_cp": 2, "kind": "ident", "token": "x"}
            sites.append(site)
    sample = draw(sites, split, synthetic=synthetic)
    for s in sample["sites"]:
        tgt = {"file": f"{s['repo']}/d.ts", "line": s["line"], "col_cp": 0}
        outcomes[s["site_id"]] = {"served": True, "target": tgt}
        labels[s["site_id"]] = label(s["site_id"], s["line"], file=tgt["file"], synthetic=synthetic, digest=split["split_digest"])
    return {"sample": sample, "outcomes": outcomes, "labels": labels}


def run(b: dict[str, Any], **kw: Any) -> dict[str, Any]:
    return evaluate_partial(b["sample"], b["outcomes"], b["labels"], kw.pop("split", SPLIT), **kw)


class Judge(unittest.TestCase):
    OUT = {"served": True, "target": {"file": "d.ts", "line": 3, "col_cp": 0}}

    def test_cases(self) -> None:
        self.assertEqual(judge({"served": False, "target": None}, None), "abstained")
        self.assertEqual(judge(self.OUT, None), "unlabelled")
        self.assertEqual(judge(self.OUT, label("s", 3)), "correct")
        self.assertEqual(judge(self.OUT, label("s", 4)), "wrong")
        self.assertEqual(judge(self.OUT, label("s", 3, file="e.ts")), "wrong")
        self.assertEqual(judge(self.OUT, label("s", 3, truth="external")), "wrong")
        self.assertEqual(judge(self.OUT, label("s", 3, truth="no_definition")), "wrong")
        self.assertEqual(judge(self.OUT, label("s", 3, truth="ambiguous")), "unadjudicable")


class Evaluate(unittest.TestCase):
    def test_clean_large_sample_passes_with_references_not_run(self) -> None:
        r = run(build())
        self.assertEqual(r["verdict"], "PASS")
        self.assertGreaterEqual(r["definition_precision"]["lower_bound"], 0.99)
        self.assertEqual(r["bucket"], "partial")
        self.assertFalse(r["pooled_with_complete"])
        for k, v in NOT_RUN_REFERENCES.items():
            self.assertEqual(r[k], v)

    def test_a_handful_of_errors_is_not_verified(self) -> None:
        b = build()
        for sid in list(b["outcomes"])[:6]:
            b["labels"][sid] = label(sid, 9999)
        r = run(b)
        self.assertEqual(r["verdict"], "NOT_VERIFIED")
        self.assertLess(r["definition_precision"]["lower_bound"], 0.99)

    def test_ambiguous_labels_count_as_errors(self) -> None:
        clean = run(build())["definition_precision"]["lower_bound"]
        b = build()
        sid = next(iter(b["outcomes"]))
        b["labels"][sid] = label(sid, 1, truth="ambiguous")
        r = run(b)
        self.assertEqual(r["counts"]["unadjudicable"], 1)
        self.assertLess(r["definition_precision"]["lower_bound"], clean)
        for sid in list(b["outcomes"])[:6]:
            b["labels"][sid] = label(sid, 1, truth="ambiguous")
        self.assertEqual(run(b)["verdict"], "NOT_VERIFIED")

    def test_abstentions_are_coverage_not_errors(self) -> None:
        b = build()
        base = run(b)
        for sid in list(b["outcomes"])[:100]:
            b["outcomes"][sid] = {"served": False, "target": None}
            del b["labels"][sid]
        r = run(b)
        self.assertEqual(r["counts"]["abstained"], 100)
        self.assertEqual(r["definition_precision"]["point_unweighted"], 1.0)
        self.assertLess(r["coverage"]["weighted_served_fraction"], 1.0)
        self.assertEqual(base["coverage"]["weighted_served_fraction"], 1.0)

    def test_unlabelled_served_sites_block_any_bound(self) -> None:
        b = build()
        del b["labels"][next(iter(b["labels"]))]
        r = run(b)
        self.assertEqual(r["verdict"], "NOT_VERIFIED")
        self.assertIn("no label", " ".join(r["definition_precision"]["blockers"]))
        self.assertEqual(r["definition_precision"]["lower_bound"], 0.0)

    def test_floors_block_small_samples(self) -> None:
        r = run(build(per_repo=5))
        self.assertEqual(r["verdict"], "NOT_VERIFIED")
        self.assertTrue(r["definition_precision"]["blockers"])

    def test_labelling_not_allowed_blocks(self) -> None:
        split = {**SPLIT, "labelling_allowed": False}
        r = run(build(split=split), split=split)
        self.assertEqual(r["verdict"], "NOT_VERIFIED")

    def test_no_labels_at_all_is_not_verified(self) -> None:
        b = build()
        r = evaluate_partial(b["sample"], {k: {"served": False, "target": None} for k in b["outcomes"]}, {}, SPLIT)
        self.assertEqual(r["verdict"], "NOT_VERIFIED")
        self.assertEqual(r["definition_precision"]["served_labelled_sites"], 0)
        self.assertEqual(r["coverage"]["weighted_served_fraction"], 0.0)

    def test_unequal_inclusion_probabilities_inflate_the_design_effect(self) -> None:
        sites = [{"repo": HELDOUT[0], "file": "a.ts", "line": i + 1, "col_cp": 0, "kind": "ident", "token": "x"} for i in range(600)]
        sites += [
            {"repo": r, "file": "a.ts", "line": i + 1, "col_cp": 0, "kind": "ident", "token": "x"} for r in HELDOUT[1:] for i in range(60)
        ]
        sample = draw(sites, SPLIT)
        outcomes = {s["site_id"]: {"served": True, "target": {"file": s["site_id"], "line": 1, "col_cp": 0}} for s in sample["sites"]}
        labels = {s["site_id"]: label(s["site_id"], 1, file=s["site_id"]) for s in sample["sites"]}
        r = evaluate_partial(sample, outcomes, labels, SPLIT)
        self.assertGreater(r["definition_precision"]["weight_deff"], 1.0)

    def test_same_relative_target_in_two_repositories_is_two_clusters(self) -> None:
        sites = [{"repo": r, "file": "src/a.ts", "line": 1, "col_cp": 0, "kind": "ident", "token": "x"} for r in HELDOUT[:2]]
        sample = draw(sites, SPLIT)
        same = {"file": "src/index.ts", "line": 1, "col_cp": 0}
        outcomes = {s["site_id"]: {"served": True, "target": same} for s in sample["sites"]}
        labels = {s["site_id"]: label(s["site_id"], 1, file="src/index.ts") for s in sample["sites"]}
        r = evaluate_partial(sample, outcomes, labels, SPLIT)
        self.assertEqual(r["definition_precision"]["served_targets"], 2)

    def test_errors_in_a_subsampled_cell_cannot_be_hidden_by_unweighted_counts(self) -> None:
        big, small = HELDOUT[0], HELDOUT[1:]
        sites = [{"repo": big, "file": "a.ts", "line": i + 1, "col_cp": 0, "kind": "ident", "token": "x"} for i in range(600)]
        sites += [{"repo": r, "file": "a.ts", "line": i + 1, "col_cp": 0, "kind": "ident", "token": "x"} for r in small for i in range(60)]
        sample = draw(sites, SPLIT)
        outcomes = {s["site_id"]: {"served": True, "target": {"file": s["site_id"], "line": 1, "col_cp": 0}} for s in sample["sites"]}
        labels = {s["site_id"]: label(s["site_id"], 1, file=s["site_id"]) for s in sample["sites"]}
        big_sites = [s["site_id"] for s in sample["sites"] if s["repo"] == big][:3]
        for sid in big_sites:  # 3 errors among 60 drawn from 600: weight 10 each
            labels[sid] = label(sid, 2, file=sid)
        r = evaluate_partial(sample, outcomes, labels, SPLIT)["definition_precision"]
        self.assertLess(r["point_weighted"], r["point_unweighted"])
        from corpus_stats import cp_lower

        n_eff = int(r["served_labelled_sites"] / r["deff"] + 1e-9)
        import math

        weighted_cp = cp_lower(n_eff - math.ceil((1 - r["point_weighted"]) * n_eff - 1e-9), n_eff, 0.05)
        self.assertLessEqual(r["lower_bound"], weighted_cp + 1e-12)

    def test_rejects_other_buckets_scopes_and_digests(self) -> None:
        other = {**SPLIT, "assignments": {**SPLIT["assignments"], "org/repo99": "heldout"}}
        b = build()
        b["sample"] = {
            **b["sample"],
            "sites": b["sample"]["sites"] + [{**b["sample"]["sites"][0], "repo": "org/complete1", "site_id": "z", "pi": 1.0}],
        }
        b["outcomes"]["z"] = {"served": False, "target": None}
        with self.assertRaises(ValueError):
            run(b)
        with self.assertRaises(ValueError):
            run(build(), split={**other, "split_digest": "0" * 64})
        dev = draw(build()["sample"]["sites"], SPLIT, scope="dev")
        with self.assertRaises(ValueError):
            evaluate_partial(dev, {}, {}, SPLIT)

    def test_synthetic_repositories_and_labels_are_never_scored_as_heldout(self) -> None:
        syn_repos = [f"synthetic/dryrun{i}" for i in range(12)]
        split = {**assign([{"repo": r} for r in syn_repos]), "labelling_allowed": False}
        held = sorted(r for r, s in split["assignments"].items() if s == "heldout")
        b = build(repos=held, split=split, synthetic=True)
        with self.assertRaises(ValueError):
            run(b, split=split)
        r = run(b, split=split, dry_run=True)
        self.assertEqual(r["verdict"], SYNTHETIC_VERDICT)
        self.assertIsNone(r["definition_precision"]["strongest_claim"])
        self.assertIn("NOT a Gate B result", r["banner"])
        real = build()
        for v in real["labels"].values():
            v["provenance"]["synthetic"] = True
        with self.assertRaises(ValueError):
            run(real)
        with self.assertRaises(ValueError):
            run(real, dry_run=True)  # a dry run must be all-synthetic repositories


class FixtureStratum(unittest.TestCase):
    def test_counts_per_family_without_bound_or_verdict(self) -> None:
        sites = [
            {"repo": "synthetic/fixture-rootDirs", "site_id": "a", "family": "rootDirs"},
            {"repo": "synthetic/fixture-rootDirs", "site_id": "b", "family": "rootDirs"},
            {"repo": "synthetic/fixture-allowJs", "site_id": "c", "family": "allowJs"},
        ]
        out = {
            "a": {"served": True, "target": {"file": "d.ts", "line": 1, "col_cp": 0}},
            "b": {"served": False, "target": None},
            "c": {"served": True, "target": {"file": "d.ts", "line": 1, "col_cp": 0}},
        }
        labels = {"a": label("a", 1, synthetic=True), "c": label("c", 2, synthetic=True)}
        d = describe_fixture_stratum(sites, out, labels, DIGEST)
        self.assertEqual(d["families"]["rootDirs"]["correct"], 1)
        self.assertEqual(d["families"]["rootDirs"]["abstained"], 1)
        self.assertEqual(d["families"]["allowJs"]["wrong"], 1)
        self.assertNotIn("verdict", d)
        self.assertNotIn("lower_bound", str(d))

    def test_rejects_real_repositories(self) -> None:
        with self.assertRaises(ValueError):
            describe_fixture_stratum([{"repo": "org/real", "site_id": "a", "family": "x"}], {}, {}, DIGEST)


if __name__ == "__main__":
    unittest.main()
