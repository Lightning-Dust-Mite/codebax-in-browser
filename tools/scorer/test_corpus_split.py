import unittest

from corpus_split import SPLITS, split_for


class SplitFor(unittest.TestCase):
    def test_is_deterministic_and_case_insensitive(self) -> None:
        self.assertEqual(split_for("pallets/click"), split_for("pallets/click"))
        self.assertEqual(split_for("Pallets/Click"), split_for("pallets/click"))

    def test_returns_a_known_split(self) -> None:
        for repo in ("pallets/click", "psf/requests", "sindresorhus/ky", "colinhacks/zod"):
            self.assertIn(split_for(repo), SPLITS)

    def test_roughly_balanced_over_many_names(self) -> None:
        heldout = sum(split_for(f"owner/repo{i}") == "heldout" for i in range(400))
        self.assertGreater(heldout, 150)
        self.assertLess(heldout, 250)

    def test_pinned_examples_never_change(self) -> None:
        # Changing these would silently move repositories between splits: a protocol violation.
        self.assertEqual(
            {r: split_for(r) for r in ("pallets/click", "psf/requests", "sindresorhus/ky", "colinhacks/zod")},
            {"pallets/click": "heldout", "psf/requests": "heldout", "sindresorhus/ky": "dev", "colinhacks/zod": "heldout"},
        )

    def test_rejects_malformed_names(self) -> None:
        for bad in ("", "noslash", "/x", "x/", "a/b/c", "a b/c"):
            with self.assertRaises(ValueError):
                split_for(bad)


if __name__ == "__main__":
    unittest.main()
