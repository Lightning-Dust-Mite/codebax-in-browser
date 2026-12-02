"""Merge blind adjudication passes into one label set per packet (docs/corpus/ADJUDICATION.md).

A packet labelled once keeps its first-pass labels. A double-labelled packet keeps a site's label when both passes agree;
where they differ the third pass decides, and a disagreement without a third pass is an error (a label is never guessed).
The record keeps every pass's label per site so the merge can be audited; nothing here reads a repository or an analyzer.
"""

from collections.abc import Mapping, Sequence
from typing import Any


def merge_packet(
    packet: Mapping[str, Any],
    first: Mapping[str, Any],
    second: Mapping[str, Any] | None = None,
    third: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """One packet's final labels with provenance. Responses must already be validated against the packet."""
    sites = [f"{s['file']}:{s['line']}:{s['col_cp']}" for s in packet["sites"]]
    final: dict[str, str] = {}
    resolved_by_third: list[str] = []
    for site in sites:
        a = first["labels"][site]
        if second is None:
            final[site] = a
            continue
        b = second["labels"][site]
        if a == b:
            final[site] = a
        elif third is None:
            raise ValueError(f"packet {packet['packet_id']} site {site}: passes disagree ({a} vs {b}) and there is no third pass")
        else:
            final[site] = third["labels"][site]
            resolved_by_third.append(site)
    record: dict[str, Any] = {
        "packet_id": packet["packet_id"],
        "repo": packet["repo"],
        "sha": packet["sha"],
        "def": {k: packet["def"][k] for k in ("file", "line", "col_cp", "token")},
        "labels": final,
        "def_alternatives": list(first.get("def_alternatives", [])),
        "undecidable": sorted(set(first.get("undecidable", [])) | set((second or {}).get("undecidable", []))),
        "constructor_sites": list(first.get("constructor_sites", [])),
        "passes": 1 + (second is not None) + (third is not None),
    }
    if resolved_by_third:
        record["resolved_by_third_pass"] = {
            site: {"first": first["labels"][site], "second": (second or {})["labels"][site], "third": final[site]}
            for site in resolved_by_third
        }
    return record


def merge_all(
    packets: Mapping[str, Mapping[str, Any]],
    first: Mapping[str, Mapping[str, Any]],
    second: Mapping[str, Mapping[str, Any]],
    third: Mapping[str, Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Merge every packet in packet-id order. Every packet needs a first pass; extra responses for unknown packets are errors."""
    for name, group in (("first", first), ("second", second), ("third", third)):
        unknown = sorted(set(group) - set(packets))
        if unknown:
            raise ValueError(f"{name}-pass responses for unknown packets: {unknown}")
    missing = sorted(set(packets) - set(first))
    if missing:
        raise ValueError(f"packets without a first pass: {missing}")
    return [merge_packet(packets[pid], first[pid], second.get(pid), third.get(pid)) for pid in sorted(packets)]


def final_label_counts(records: Sequence[Mapping[str, Any]]) -> dict[str, int]:
    """Final label totals over all sites."""
    counts: dict[str, int] = {}
    for record in records:
        for label in record["labels"].values():
            counts[label] = counts.get(label, 0) + 1
    return dict(sorted(counts.items()))
