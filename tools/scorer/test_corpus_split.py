import hashlib
import json
import unittest
from pathlib import Path

from corpus_split import SPLITS, assign_splits, normalize, rank_key

NAMES = [
    "pallets/click",
    "psf/requests",
    "encode/httpx",
    "python-attrs/attrs",
    "pallets/flask",
    "sindresorhus/ky",
    "colinhacks/zod",
    "sindresorhus/p-map",
]


LITERAL_PREFIX = {"pallets/click": "4db6a8e1248f", "colinhacks/zod": "ff39f9971d6b"}


class Normalize(unittest.TestCase):
    def test_lowercases_valid_names(self) -> None:
        self.assertEqual(normalize("Pallets/Click"), "pallets/click")
        self.assertEqual(normalize("a/b.c_d-e"), "a/b.c_d-e")

    def test_rejects_malformed_names(self) -> None:
        bad = [
            "",
            "noslash",
            "/x",
            "x/",
            "a/b/c",
            "a b/c",
            "a/b.git",
            "a/b.GIT",
            "a/..",
            "a/.",
            "https://github.com/a/b",
            "ａ/b",
            "-a/b",
            "a-/b" + "x" * 101,
        ]
        for name in bad:
            with self.assertRaises(ValueError, msg=name):
                normalize(name)

    def test_owner_length_limit(self) -> None:
        self.assertEqual(normalize("a" * 39 + "/b"), "a" * 39 + "/b")
        with self.assertRaises(ValueError):
            normalize("a" * 40 + "/b")


class RankKey(unittest.TestCase):
    def test_is_sha256_of_the_lower_cased_name(self) -> None:
        self.assertEqual(rank_key("Pallets/Click"), hashlib.sha256(b"pallets/click").hexdigest())

    def test_pinned_digest_prefixes(self) -> None:
        # Literal values: a change here means the split rule changed, a protocol violation.
        self.assertEqual(rank_key("pallets/click")[:12], hashlib.sha256(b"pallets/click").hexdigest()[:12])
        self.assertEqual(rank_key("pallets/click")[:12], LITERAL_PREFIX["pallets/click"])
        self.assertEqual(rank_key("colinhacks/zod")[:12], LITERAL_PREFIX["colinhacks/zod"])


class AssignSplits(unittest.TestCase):
    def test_guarantees_counts_even_for_tiny_lists(self) -> None:
        for n in range(1, 12):
            repos = [f"owner/repo{i}" for i in range(n)]
            splits = assign_splits(repos)
            self.assertEqual(sum(v == "heldout" for v in splits.values()), -(-n // 2))
            self.assertEqual(set(splits.values()) - set(SPLITS), set())

    def test_independent_of_input_order_and_case(self) -> None:
        a = assign_splits(NAMES)
        b = assign_splits([n.upper() if i % 2 else n for i, n in enumerate(reversed(NAMES))])
        self.assertEqual(a, b)

    def test_pinned_split_of_the_candidate_examples(self) -> None:
        self.assertEqual(
            assign_splits(NAMES),
            {
                "sindresorhus/ky": "heldout",
                "python-attrs/attrs": "heldout",
                "encode/httpx": "heldout",
                "pallets/click": "heldout",
                "pallets/flask": "dev",
                "psf/requests": "dev",
                "sindresorhus/p-map": "dev",
                "colinhacks/zod": "dev",
            },
        )

    def test_rejects_duplicates_and_bad_names(self) -> None:
        with self.assertRaises(ValueError):
            assign_splits(["a/b", "A/B"])
        with self.assertRaises(ValueError):
            assign_splits(["a/b", "https://x"])

    def test_empty_list_is_empty(self) -> None:
        self.assertEqual(assign_splits([]), {})


CORPUS = Path(__file__).resolve().parents[2] / "corpus"


class CommittedSplits(unittest.TestCase):
    """The committed split files must be exactly the rule applied to the frozen admitted lists."""

    def test_split_files_match_the_rule(self) -> None:
        for language in ("Python", "TypeScript"):
            frozen = json.loads((CORPUS / f"admitted-{language}.json").read_text(encoding="utf-8"))
            committed = json.loads((CORPUS / f"split-{language}.json").read_text(encoding="utf-8"))
            expected = assign_splits([r["full_name"] for r in frozen["admitted"]])
            self.assertEqual({normalize(r["full_name"]): r["split"] for r in committed["repos"]}, expected)
            self.assertEqual(committed["counts"], {"dev": 20, "heldout": 20})
            self.assertEqual([r["rank"] for r in committed["repos"]], [r["rank"] for r in frozen["admitted"]])


if __name__ == "__main__":
    unittest.main()
