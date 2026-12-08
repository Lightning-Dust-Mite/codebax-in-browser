"""Equal-probability key-threshold draw of the Gate B corpus v3 main sample (PROTOCOL V3 sections 5.1, 5.3, 5.7; CIB-58).

IMPLEMENTATION AND TESTS ONLY. This module is never executed against a real frame or a real label in the CIB-58 simulator follow-up; the
tests use synthetic frames. It reads no file: the frame entries, the domain list and any committed symbol-id list are ARGUMENTS supplied by
the (later, authorised, reuse-log-first) caller.

Rule: key_i = sha256(f"{seed}|main|{sym_id}") (the committed v1 construction, `corpus_sample._key`), u_i = key_i / 2^256, a symbol of the
domain with 1 to `cap` candidate sites is SELECTED iff u_i <= pi*. Every such symbol has the same inclusion probability pi*. The v1 main
sample was the first 300 symbols of the whole 20-repository frame in ascending key order, so it is exactly `{u <= u_300}`; `nesting_ok`
asserts `u_300 <= pi*`, and `v1_main_ids_check` compares the recomputed first-n ids with a committed list (symbol ids only, keys only).
Comparison is done on the integer key against the exact integer threshold `int(pi* * 2^256)` (a power-of-two scaling of a float is exact),
so `<=` is exact and no rounding of u can move a symbol across the threshold.
"""

from collections.abc import Collection, Mapping, Sequence
from typing import Any

from corpus_candidates import MAX_CANDIDATES
from corpus_sample import FrameEntry, _key

KEY_SPACE = 2**256


def key_int(seed: int, sym_id: str) -> int:
    """The main-order key of a symbol as an integer in [0, 2^256)."""
    return int(_key(seed, "main", sym_id), 16)


def key_fraction(seed: int, sym_id: str) -> float:
    """u = key / 2^256 in [0, 1), for reporting only; decisions use the integer key."""
    return key_int(seed, sym_id) / KEY_SPACE


def threshold_int(pi_star: float) -> int:
    """Exact integer threshold: a key is selected iff key <= threshold_int(pi*)."""
    if not 0.0 < pi_star <= 1.0:
        raise ValueError("require 0 < pi_star <= 1")
    return int(pi_star * KEY_SPACE)


def _in_frame(entry: FrameEntry, cap: int) -> bool:
    return 1 <= entry["k"] <= cap


def _unique(entries: Sequence[FrameEntry]) -> None:
    ids = [e["sym_id"] for e in entries]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate sym_id in the frame")


def select(
    frame_entries: Sequence[FrameEntry], seed: int, pi_star: float, domain_repos: Collection[str], cap: int = MAX_CANDIDATES
) -> list[FrameEntry]:
    """The equal-probability main sample: domain symbols with 1..cap candidate sites and key <= pi*, in ascending key order.

    Symbols outside the domain, with no candidate site or above the cap (the high-fan-out stratum) are not drawn.
    """
    if not domain_repos:
        raise ValueError("the domain must name at least one repository")
    _unique(frame_entries)
    limit = threshold_int(pi_star)
    keyed = [(key_int(seed, e["sym_id"]), e) for e in frame_entries if e["repo"] in domain_repos and _in_frame(e, cap)]
    return [e for k, e in sorted(keyed, key=lambda t: (t[0], t[1]["sym_id"])) if k <= limit]


def prefix_key(frame_entries: Sequence[FrameEntry], seed: int, n_prefix: int, cap: int = MAX_CANDIDATES) -> int:
    """The n-th smallest key (u_n) over the 1..cap frame of `frame_entries` (the v1 20-repository frame for the nesting check)."""
    _unique(frame_entries)
    keys = sorted(key_int(seed, e["sym_id"]) for e in frame_entries if _in_frame(e, cap))
    if not 1 <= n_prefix <= len(keys):
        raise ValueError("n_prefix must be between 1 and the frame size")
    return keys[n_prefix - 1]


def nesting_ok(frame_entries: Sequence[FrameEntry], seed: int, n_prefix: int, pi_star: float, cap: int = MAX_CANDIDATES) -> bool:
    """True iff the first `n_prefix` symbols of the v1 key order all lie in {u <= pi*}, i.e. u_n <= pi*. `frame_entries` is the v1 frame."""
    return prefix_key(frame_entries, seed, n_prefix, cap) <= threshold_int(pi_star)


def v1_main_ids_check(
    frame_entries: Sequence[FrameEntry], seed: int, committed_ids: Collection[str], n_prefix: int = 300, cap: int = MAX_CANDIDATES
) -> dict[str, Any]:
    """Keys-only proof that the reused set is the labelled set (section 5.7 item 5).

    Recomputes the first `n_prefix` symbol ids of the v1 key order and compares them, as a set, with `committed_ids` (symbol ids only,
    supplied by the caller from the committed v1 main list). Returns the verdict and the two differences; reads no label content.
    """
    _unique(frame_entries)
    ordered = sorted((e for e in frame_entries if _in_frame(e, cap)), key=lambda e: (key_int(seed, e["sym_id"]), e["sym_id"]))
    recomputed = {e["sym_id"] for e in ordered[:n_prefix]}
    committed = set(committed_ids)
    return {
        "match": recomputed == committed and len(committed) == len(committed_ids),
        "n_prefix": n_prefix,
        "n_committed": len(committed_ids),
        "only_recomputed": sorted(recomputed - committed),
        "only_committed": sorted(committed - recomputed),
    }


def select_excluding_band(
    frame_entries: Sequence[FrameEntry],
    seed: int,
    pi_star: float,
    domain_repos: Collection[str],
    band_key: int,
    cap: int = MAX_CANDIDATES,
) -> list[FrameEntry]:
    """The fallback and sensitivity sample `{u_300 < u <= pi*}`: the WHOLE key band `key <= band_key` is excluded in every in-domain
    repository,
    so the inclusion probability stays equal (pi* - u_300). `band_key` is `prefix_key` of the v1 frame."""
    return [e for e in select(frame_entries, seed, pi_star, domain_repos, cap) if key_int(seed, e["sym_id"]) > band_key]


def inclusion_summary(frame_entries: Sequence[FrameEntry], seed: int, pi_star: float, domain_repos: Collection[str]) -> Mapping[str, Any]:
    """Counts only: domain frame size, realised sample size M, the expected size pi* x N, and the repositories reached."""
    frame = [e for e in frame_entries if e["repo"] in domain_repos and _in_frame(e, MAX_CANDIDATES)]
    chosen = select(frame_entries, seed, pi_star, domain_repos)
    return {
        "frame_symbols": len(frame),
        "selected": len(chosen),
        "expected": pi_star * len(frame),
        "repositories_with_selected": len({e["repo"] for e in chosen}),
    }
