"""Step 2 of docs/corpus/PROTOCOL.md: run the fixed candidate query ONCE and commit the full ranking.

usage: corpus_query.py <language> <out.json>
Uses the authenticated `gh` CLI (the token is never read or printed). Output records the query, the date and, per repository,
the numeric id, full name, star count and the metadata the eligibility rules need.
"""

import datetime
import json
import subprocess
import sys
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


def fetch_page(query: str, page: int) -> list[dict[str, Any]]:
    out = subprocess.run(
        ["gh", "api", "-X", "GET", "search/repositories", "-f", f"q={query}", "-f", "sort=stars", "-f", "order=desc",
         "-f", f"per_page={PER_PAGE}", "-f", f"page={page}"],
        capture_output=True, text=True, check=True,
    )  # fmt: skip
    return json.loads(out.stdout)["items"]


def main(language: str, out_path: str) -> None:
    query = build_query(language)
    ranking: list[dict[str, Any]] = []
    for page in range(1, API_CAP // PER_PAGE + 1):
        items = fetch_page(query, page)
        ranking.extend(parse_item(i) for i in items)
        if len(items) < PER_PAGE:
            break
    ids = [r["id"] for r in ranking]
    if len(set(ids)) != len(ids):
        raise RuntimeError("duplicate repositories in the ranking (the search results shifted during paging); rerun")
    record = {
        "protocol": "docs/corpus/PROTOCOL.md v1 step 2",
        "query": query,
        "sort": "stars desc",
        "date": datetime.date.today().isoformat(),
        "count": len(ranking),
        "ranking": ranking,
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(record, f, indent=1)
        f.write("\n")
    print(f"{language}: {len(ranking)} repositories -> {out_path}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
