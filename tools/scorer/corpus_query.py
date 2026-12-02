"""Step 2 of docs/corpus/PROTOCOL.md: run the fixed candidate query ONCE and commit the full ranking.

usage: corpus_query.py <language> <out.json>
Uses the authenticated `gh` CLI (the token is never read or printed). Output records the query, the date and, per repository,
the numeric id, full name, star count and the metadata the eligibility rules need.
"""

import datetime
import json
import os
import subprocess
import sys
import tempfile
from typing import Any

QUERY_TEMPLATE = "language:{language} stars:>200"
PER_PAGE = 100
API_CAP = 1000  # the search API returns at most 1000 results


def build_query(language: str) -> str:
    if language not in ("Python", "TypeScript"):
        raise ValueError(f"unsupported language {language!r}")
    return QUERY_TEMPLATE.format(language=language)


def parse_item(item: dict[str, Any]) -> dict[str, Any]:
    """Keep only the fields the protocol needs; a missing field is an error, never a silent default."""
    license_info = item.get("license")
    return {
        "id": int(item["id"]),
        "full_name": str(item["full_name"]),
        "stars": int(item["stargazers_count"]),
        "fork": bool(item["fork"]),
        "archived": bool(item["archived"]),
        "is_template": bool(item.get("is_template", False)),
        "mirror": item.get("mirror_url") is not None,
        "license_spdx": None if license_info is None else license_info.get("spdx_id"),
        "language": item.get("language"),
        "default_branch": str(item["default_branch"]),
        "pushed_at": str(item["pushed_at"]),
    }


def fetch_page(query: str, page: int) -> dict[str, Any]:
    """One search page. A failing `gh` call raises with its stderr (rate limits and auth problems must be visible)."""
    out = subprocess.run(
        ["gh", "api", "-X", "GET", "search/repositories", "-f", f"q={query}", "-f", "sort=stars", "-f", "order=desc",
         "-f", f"per_page={PER_PAGE}", "-f", f"page={page}"],
        capture_output=True, text=True, check=False,
    )  # fmt: skip
    if out.returncode != 0:
        raise RuntimeError(f"gh api failed on page {page}: {out.stderr.strip()[:500]}")
    page_data: dict[str, Any] = json.loads(out.stdout)
    if page_data.get("incomplete_results"):
        raise RuntimeError(f"search page {page} reported incomplete_results; rerun later (the ranking must not be truncated)")
    return page_data


def check_ranking(ranking: list[dict[str, Any]], total_count: int) -> None:
    """Integrity guards before anything is frozen: no duplicates, stars non-increasing, count consistent with the API's total."""
    ids = [r["id"] for r in ranking]
    if len(set(ids)) != len(ids):
        raise RuntimeError("duplicate repositories in the ranking (the search results shifted during paging); rerun")
    stars = [r["stars"] for r in ranking]
    if any(a < b for a, b in zip(stars, stars[1:], strict=False)):
        raise RuntimeError("stars are not non-increasing: the ranking shifted while paging; rerun")
    if len(ranking) < min(total_count, API_CAP):
        raise RuntimeError(f"fetched {len(ranking)} of {min(total_count, API_CAP)} expected results; rerun")


def main(language: str, out_path: str) -> None:
    if os.path.exists(out_path):
        raise FileExistsError(
            f"{out_path} exists: the query runs ONCE (docs/corpus/PROTOCOL.md); a new ranking needs a corpus-version bump"
        )
    query = build_query(language)
    ranking: list[dict[str, Any]] = []
    total_count = 0
    for page in range(1, API_CAP // PER_PAGE + 1):
        page_data = fetch_page(query, page)
        items = page_data["items"]
        total_count = int(page_data["total_count"])
        ranking.extend(parse_item(i) for i in items)
        if len(items) < PER_PAGE:
            break
    check_ranking(ranking, total_count)
    record = {
        "protocol": "docs/corpus/PROTOCOL.md v1 step 2",
        "query": query,
        "sort": "stars desc",
        "date": datetime.datetime.now(datetime.UTC).date().isoformat(),
        "total_count": total_count,
        "count": len(ranking),
        "ranking": ranking,
    }
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(out_path)), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(record, f, indent=1)
            f.write("\n")
        os.link(tmp, out_path)  # fails if the file appeared meanwhile: never overwrite a frozen ranking
    finally:
        os.unlink(tmp)
    print(f"{language}: {len(ranking)} repositories -> {out_path}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
