"""The `corpus-labels` v1 artifact: merged adjudication records as one versioned, validated, hash-pinned document (ADR-0005 section 6).

One document holds one language and one split. Input: the merged per-packet records of `corpus_heldout_labels.merge_packet`
(plus the optional carried-over audit fields below). Output: a document whose bytes are deterministic (`canonical_bytes`) and
whose `content_hash` covers everything but the hash itself. `corpus_hash` pins a set of documents (a corpus version).
`validate` / `validate_corpus` enforce: pinned 40-hex SHAs, one SHA and one split per repository, dev and heldout repositories
disjoint, the label vocabulary, undecidable sites `optional`, `def_alternatives` `not_target`, and provenance by blind
adjudication only (`corpus_scorer_labels.validate_provenance`). Nothing here reads a repository, runs an analyzer or draws a sample.
"""

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from typing import Any

from corpus_candidates import LABELS
from corpus_scorer_labels import validate_provenance

FORMAT = "corpus-labels/1"
LANGUAGES = ("Python", "TypeScript")
SPLITS = ("dev", "heldout")
# audit fields copied from a merged record when present; their absence is not an error (older merges did not record them)
OPTIONAL_FIELDS = ("rationale_first_pass", "resolved_by_third_pass", "def_alternatives_conflicts", "category", "adjudicators", "kind")
_DOC_KEYS = frozenset({"format", "language", "split", "labelled_by", "repos", "symbols", "content_hash"})
_REQUIRED = ("packet_id", "repo", "sha", "def", "labels", "def_alternatives", "undecidable", "constructor_sites", "passes")
_SYMBOL_KEYS = frozenset({*_REQUIRED, "split", "provenance", "undecidable_conflicts", *OPTIONAL_FIELDS}) - {"passes"}
_PASS_KEYS = ("first", "second", "third")

_SHA = re.compile(r"[0-9a-f]{40}")
_SITE = re.compile(r".+:[0-9]+:[0-9]+")
_DEF_KEYS = ("file", "line", "col_cp", "token")


def build(records: Sequence[Mapping[str, Any]], language: str, split: str, labelled_by: str) -> dict[str, Any]:
    """The document for merged `records` of one language and split; raises ValueError unless the result validates."""
    symbols: list[dict[str, Any]] = []
    for r in records:
        _check_record(r)
        symbol: dict[str, Any] = {
            "packet_id": r["packet_id"],
            "repo": r["repo"],
            "sha": r["sha"],
            "split": split,
            "def": {k: r["def"][k] for k in _DEF_KEYS},
            "labels": dict(sorted(r["labels"].items())),
            "def_alternatives": sorted(r["def_alternatives"]),
            "undecidable": sorted(s for s in r["undecidable"] if r["labels"].get(s) == "optional"),
            "constructor_sites": sorted(r["constructor_sites"]),
            "provenance": {"method": "blind_adjudication", "passes": r["passes"]},
        }
        symbol.update({k: r[k] for k in OPTIONAL_FIELDS if k in r})
        # a pass flagged a site undecidable but a later pass decided it other than `optional`: kept as a record, not a flag
        conflicts = {s: r["labels"][s] for s in sorted(r["undecidable"]) if r["labels"].get(s) not in (None, "optional")}
        if conflicts:
            symbol["undecidable_conflicts"] = conflicts
        symbols.append(symbol)
    symbols.sort(key=lambda s: s["packet_id"])
    repos: dict[str, str] = {}
    for s in symbols:
        repos.setdefault(s["repo"], s["sha"])
    doc: dict[str, Any] = {
        "format": FORMAT,
        "language": language,
        "split": split,
        "labelled_by": labelled_by,
        "repos": dict(sorted(repos.items())),
        "symbols": symbols,
    }
    doc["content_hash"] = content_hash(doc)
    validate(doc)
    return doc


def _check_record(r: Mapping[str, Any]) -> None:
    """ValueError (never KeyError) for a merged record that lacks what `build` reads or lists a site it never labelled."""
    pid = r.get("packet_id")
    missing = [k for k in _REQUIRED if k not in r]
    if missing:
        raise ValueError(f"record {pid!r}: missing {missing}")
    d, labels = r["def"], r["labels"]
    if not isinstance(d, Mapping) or any(k not in d for k in _DEF_KEYS):
        raise ValueError(f"record {pid!r}: def needs {list(_DEF_KEYS)}")
    if not isinstance(labels, Mapping):
        raise ValueError(f"record {pid!r}: labels must be an object")
    for field in ("def_alternatives", "undecidable", "constructor_sites"):
        if not isinstance(r[field], list):
            raise ValueError(f"record {pid!r}: {field} must be a list")
    stray = sorted(s for s in r["undecidable"] if s not in labels)
    if stray:
        raise ValueError(f"record {pid!r}: undecidable sites that are not labelled: {stray}")


def canonical_bytes(doc: Mapping[str, Any]) -> bytes:
    """Deterministic UTF-8 bytes: sorted keys, ASCII-escaped, one-space indent, trailing newline."""
    return (json.dumps(doc, sort_keys=True, indent=1, ensure_ascii=True) + "\n").encode("utf-8")


def content_hash(doc: Mapping[str, Any]) -> str:
    """SHA-256 (hex) of the canonical bytes of `doc` without its own `content_hash`."""
    return hashlib.sha256(canonical_bytes({k: v for k, v in doc.items() if k != "content_hash"})).hexdigest()


def corpus_hash(docs: Sequence[Mapping[str, Any]]) -> str:
    """SHA-256 (hex) pinning a set of documents: independent of the order they are given in."""
    lines = sorted(f"{d['language']}/{d['split']} {d['content_hash']}" for d in docs)
    return hashlib.sha256(("\n".join(lines) + "\n").encode("utf-8")).hexdigest()


def problems(doc: Mapping[str, Any]) -> list[str]:
    """Every way `doc` breaks the `corpus-labels/1` contract (empty when valid)."""
    out: list[str] = []
    unknown = sorted(set(doc) - _DOC_KEYS)
    if unknown:
        out.append(f"unknown document keys: {unknown}")
    if doc.get("format") != FORMAT:
        out.append(f"format must be {FORMAT!r}, got {doc.get('format')!r}")
    if doc.get("language") not in LANGUAGES:
        out.append(f"language must be one of {list(LANGUAGES)}, got {doc.get('language')!r}")
    split = doc.get("split")
    if split not in SPLITS:
        out.append(f"split must be one of {list(SPLITS)}, got {split!r}")
    if not isinstance(doc.get("labelled_by"), str) or not doc["labelled_by"]:
        out.append("labelled_by must be a non-empty string")
    symbols = doc.get("symbols")
    if not isinstance(symbols, list) or not symbols:
        return [*out, "symbols must be a non-empty list"]
    if not all(isinstance(s, Mapping) for s in symbols):
        return [*out, "every symbol must be an object"]
    if doc.get("content_hash") != content_hash(doc):
        out.append("content_hash does not match the document")
    ids = [str(s.get("packet_id")) for s in symbols]
    if ids != sorted(ids):
        out.append("symbols must be sorted by packet_id")
    if len(set(ids)) != len(ids):
        out.append("packet_id values must be unique")
    shas: dict[str, str] = {}
    for s in symbols:
        out += _symbol_problems(s, split, shas)
    if doc.get("repos") != dict(sorted(shas.items())):
        out.append("repos must map each repository to its pinned sha, sorted")
    try:
        validate_provenance(_prov_view(symbols))
    except ValueError as e:
        out.append(str(e))
    return out


def _prov_view(symbols: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    return {"symbols": [{"id": s.get("packet_id"), "provenance": s.get("provenance")} for s in symbols]}


def _symbol_problems(s: Mapping[str, Any], split: Any, shas: dict[str, str]) -> list[str]:
    sid = str(s.get("packet_id"))
    out: list[str] = []
    if not isinstance(s.get("packet_id"), str) or not s["packet_id"]:
        out.append("packet_id must be a non-empty string")
    repo, sha = s.get("repo"), s.get("sha")
    if not isinstance(repo, str) or not repo:
        out.append(f"{sid}: repo must be a non-empty string")
    if not isinstance(sha, str) or not _SHA.fullmatch(sha):
        out.append(f"{sid}: sha must be a 40-character lowercase hex commit")
    elif isinstance(repo, str):
        if shas.setdefault(repo, sha) != sha:
            out.append(f"{sid}: repo {repo} is pinned to more than one sha")
    if s.get("split") != split:
        out.append(f"{sid}: split {s.get('split')!r} differs from the document split {split!r}")
    unknown = sorted(set(s) - _SYMBOL_KEYS)
    if unknown:
        out.append(f"{sid}: unknown keys {unknown}")
    d = s.get("def")
    if not isinstance(d, Mapping) or set(d) != set(_DEF_KEYS):
        out.append(f"{sid}: def needs exactly {list(_DEF_KEYS)}")
    else:
        for key in ("file", "token"):
            if not isinstance(d[key], str) or not d[key]:
                out.append(f"{sid}: def.{key} must be a non-empty string")
        for key in ("line", "col_cp"):
            if not _is_int(d[key]) or d[key] < (1 if key == "line" else 0):
                out.append(f"{sid}: def.{key} must be an integer >= {1 if key == 'line' else 0}")
    labels = s.get("labels")
    if not isinstance(labels, Mapping) or not labels:
        return [*out, f"{sid}: labels must be a non-empty object"]
    for site, label in labels.items():
        if not _SITE.fullmatch(site) or site.startswith("/") or ".." in site.split(":")[0].split("/"):
            out.append(f"{sid}: site {site!r} is not a repo-relative file:line:col")
        if label not in LABELS:
            out.append(f"{sid}: label {label!r} at {site} is not one of {list(LABELS)}")
    for field, wanted in (("def_alternatives", "not_target"), ("undecidable", "optional"), ("constructor_sites", None)):
        value = s.get(field)
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            out.append(f"{sid}: {field} must be a list of sites")
            continue
        if value != sorted(set(value)):
            out.append(f"{sid}: {field} must be sorted and free of duplicates")
        for site in value:
            if site not in labels:
                out.append(f"{sid}: {field} entry {site} is not a labelled site")
            elif wanted is not None and labels[site] != wanted:
                out.append(f"{sid}: {field} entry {site} must be labelled {wanted}")
    prov = s.get("provenance")
    if isinstance(prov, Mapping):
        if set(prov) != {"method", "passes"}:
            out.append(f"{sid}: provenance needs exactly method and passes")
        if _is_int(prov.get("passes")) and not 1 <= prov["passes"] <= 3:
            out.append(f"{sid}: provenance passes must be 1 to 3")
    return out + _audit_problems(sid, s, labels)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _site_labels(sid: str, field: str, value: Any, labels: Mapping[str, Any]) -> list[str]:
    """`{site: label}` records: each site is labelled and carries that label (so `undecidable_conflicts` can never relabel)."""
    if not isinstance(value, Mapping) or not value:
        return [f"{sid}: {field} must be a non-empty object"]
    out: list[str] = []
    for site, label in value.items():
        if site not in labels:
            out.append(f"{sid}: {field} entry {site} is not a labelled site")
        elif label != labels[site]:
            out.append(f"{sid}: {field} entry {site} says {label!r} but the final label is {labels[site]!r}")
    return out


def _audit_problems(sid: str, s: Mapping[str, Any], labels: Mapping[str, Any]) -> list[str]:
    out: list[str] = []
    for field, excluded in (("undecidable_conflicts", "optional"), ("def_alternatives_conflicts", "not_target")):
        if field in s:
            found = _site_labels(sid, field, s[field], labels)
            out += found
            if not found:
                out += [f"{sid}: {field} entry {k} must not be {excluded}" for k, v in s[field].items() if v == excluded]
    if "resolved_by_third_pass" in s:
        value = s["resolved_by_third_pass"]
        if not isinstance(value, Mapping) or not value:
            out.append(f"{sid}: resolved_by_third_pass must be a non-empty object")
        else:
            for site, passes in value.items():
                if site not in labels:
                    out.append(f"{sid}: resolved_by_third_pass entry {site} is not a labelled site")
                elif not isinstance(passes, Mapping) or set(passes) != set(_PASS_KEYS) or any(v not in LABELS for v in passes.values()):
                    out.append(f"{sid}: resolved_by_third_pass entry {site} needs first, second, third labels")
                elif passes["third"] != labels[site]:
                    out.append(f"{sid}: resolved_by_third_pass entry {site}: third pass differs from the final label")
    if "rationale_first_pass" in s and not isinstance(s["rationale_first_pass"], str):
        out.append(f"{sid}: rationale_first_pass must be a string")
    if "category" in s and (not isinstance(s["category"], str) or not s["category"]):
        out.append(f"{sid}: category must be a non-empty string")
    if "kind" in s and (not isinstance(s["kind"], str) or not s["kind"]):
        out.append(f"{sid}: kind must be a non-empty string")
    if "adjudicators" in s:
        adj = s["adjudicators"]
        if not isinstance(adj, list) or not adj or not all(isinstance(a, str) and a for a in adj):
            out.append(f"{sid}: adjudicators must be a non-empty list of non-empty strings")
    return out


def validate(doc: Mapping[str, Any]) -> None:
    """ValueError listing every problem of one document."""
    found = problems(doc)
    if found:
        raise ValueError("; ".join(found))


def validate_corpus(docs: Sequence[Mapping[str, Any]]) -> None:
    """Validate each document, then the cross-document rules: one (language, split) per document, one split and one sha per repository."""
    found: list[str] = []
    seen: set[tuple[Any, Any]] = set()
    repo_split: dict[str, Any] = {}
    repo_sha: dict[str, Any] = {}
    for i, doc in enumerate(docs):
        found += [f"document {i}: {p}" for p in problems(doc)]
        key = (doc.get("language"), doc.get("split"))
        if key in seen:
            found.append(f"document {i}: a second document for {key}")
        seen.add(key)
        repos = doc.get("repos")
        for repo, sha in repos.items() if isinstance(repos, Mapping) else []:
            if repo_split.setdefault(repo, doc.get("split")) != doc.get("split"):
                found.append(f"repo {repo} appears in both dev and heldout")
            if repo_sha.setdefault(repo, sha) != sha:
                found.append(f"repo {repo} is pinned to more than one sha across documents")
    if found:
        raise ValueError("; ".join(found))
