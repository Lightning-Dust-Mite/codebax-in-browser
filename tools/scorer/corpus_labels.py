"""Adjudication responses to labels and agreement statistics (docs/corpus/ADJUDICATION.md, ADR-0005).

Pure functions over packets and validated responses: Cohen's kappa over per-site labels, observed agreement, the disagreement
list for the third pass, and the dev-pilot report (true-reference rate, sites per packet, decisions per hour from the
adjudicators' own minute estimates). Nothing here reads a repository or an analyzer.
"""

from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

from corpus_candidates import LABELS, site_key, validate_response


def validated(packet: Mapping[str, Any], response: Mapping[str, Any]) -> Mapping[str, str]:
    """The response's labels, or ValueError listing every problem (a label set with problems is never used)."""
    problems = validate_response(packet, response, known_sites={site_key(s["file"], s["line"], s["col_cp"]) for s in packet["sites"]})
    if problems:
        raise ValueError("; ".join(problems))
    return response["labels"]


def cohen_kappa(a: Sequence[str], b: Sequence[str]) -> float | None:
    """Cohen's kappa for two raters over the same items; None when it is undefined (no items, or chance agreement is 1)."""
    if len(a) != len(b):
        raise ValueError("raters must label the same items")
    n = len(a)
    if n == 0:
        return None
    observed = sum(x == y for x, y in zip(a, b, strict=True)) / n
    ca, cb = Counter(a), Counter(b)
    expected = sum(ca[label] * cb[label] for label in LABELS) / (n * n)
    if expected >= 1.0:
        return None
    return (observed - expected) / (1.0 - expected)


def compare(packet: Mapping[str, Any], first: Mapping[str, Any], second: Mapping[str, Any]) -> dict[str, Any]:
    """Per-site agreement of two validated responses to one packet, with the disagreeing sites for the third pass."""
    la, lb = validated(packet, first), validated(packet, second)
    keys = sorted(la)
    disagreements = [{"site": k, "first": la[k], "second": lb[k]} for k in keys if la[k] != lb[k]]
    return {
        "packet_id": packet["packet_id"],
        "sites": len(keys),
        "agree": len(keys) - len(disagreements),
        "disagreements": disagreements,
        "labels": ([la[k] for k in keys], [lb[k] for k in keys]),
    }


def pilot_report(packets: Mapping[str, Mapping[str, Any]], responses: Mapping[str, Sequence[Mapping[str, Any]]]) -> dict[str, Any]:
    """Dev-pilot summary over `packet_id -> [response, ...]` (one or two responses each)."""
    first_labels: list[str] = []
    second_labels: list[str] = []
    minutes = 0.0
    counts: Counter[str] = Counter()
    sites = 0
    doubly = 0
    disagreements: list[dict[str, Any]] = []
    for pid, rs in sorted(responses.items()):
        packet = packets[pid]
        labels = validated(packet, rs[0])
        counts.update(labels.values())
        sites += len(labels)
        minutes += sum(float(r.get("minutes", 0)) for r in rs)
        if len(rs) >= 2:
            doubly += 1
            cmp = compare(packet, rs[0], rs[1])
            first_labels += cmp["labels"][0]
            second_labels += cmp["labels"][1]
            disagreements += [{"packet_id": pid, **d} for d in cmp["disagreements"]]
    return {
        "packets": len(responses),
        "doubly_labelled": doubly,
        "sites_first_pass": sites,
        "label_counts_first_pass": {label: counts[label] for label in LABELS},
        "true_reference_rate": counts["target"] / sites if sites else None,
        "double_labelled_sites": len(first_labels),
        "observed_agreement": (sum(x == y for x, y in zip(first_labels, second_labels, strict=True)) / len(first_labels))
        if first_labels
        else None,
        "kappa": cohen_kappa(first_labels, second_labels),
        "disagreements": disagreements,
        "adjudicator_minutes": minutes,
        "decisions_per_hour": sites / (minutes / 60.0) if minutes > 0 else None,
    }
