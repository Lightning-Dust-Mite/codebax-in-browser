"""Mechanical eligibility decisions for corpus candidates (docs/corpus/PROTOCOL.md section 2).

Pure decision logic lives here and is unit-tested; the network/IO orchestration is in `corpus_eligibility_run.py`.
Every rejection carries a stable reason string so the log is auditable.
"""

import datetime
import fnmatch
import re
from typing import Any

ALLOWED_LICENSES = frozenset({"MIT", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "ISC"})
LOC_MIN, LOC_MAX = 5_000, 150_000
MIN_PARSE_RATE = 0.80
ACTIVITY_DAYS = 24 * 30  # 24 months, 30-day months (recorded, deterministic)
SIZE_CAP_KB = 100_000  # measurement-feasibility cap: larger repositories are not downloaded (recorded as unmeasured)

EXCLUDED_GLOBS = ("**/vendor/**", "**/node_modules/**", "**/dist/**", "**/*.min.*", "**/__generated__/**")
# scc language names counted per target language. `.d.ts` files are excluded separately.
SCC_LANGUAGES = {"Python": ("Python",), "TypeScript": ("TypeScript", "TSX")}


def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    """`**/x/**`-style globs with `**` matching any number of path segments (including zero)."""
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
        elif pattern.startswith("/**", i):
            out += "(?:/.*)?"
            i += 3
        elif pattern.startswith("**", i):
            out += ".*"
            i += 2
        elif pattern[i] == "*":
            out += "[^/]*"
            i += 1
        elif pattern[i] == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(pattern[i])
            i += 1
    return re.compile(f"^{out}$")


_EXCLUDE_RES = [_glob_to_regex(g) for g in EXCLUDED_GLOBS]


def parse_gitattributes(text: str) -> list[str]:
    """Path patterns marked linguist-vendored or linguist-generated (and not negated with `=false` or a leading `-`)."""
    patterns: list[str] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        pattern, attrs = parts[0], parts[1:]
        for a in attrs:
            if a in ("linguist-vendored", "linguist-generated", "linguist-vendored=true", "linguist-generated=true"):
                patterns.append(pattern)
                break
    return patterns


def is_excluded(path: str, attr_patterns: list[str]) -> bool:
    """True for protocol-excluded paths and for paths matching .gitattributes vendored/generated patterns."""
    p = path
    while p.startswith("./"):
        p = p[2:]
    if p.endswith(".d.ts") or any(r.match(p) for r in _EXCLUDE_RES):
        return True
    for pat in attr_patterns:
        pat = pat.lstrip("/")
        if "/" not in pat:
            if fnmatch.fnmatch(p.rsplit("/", 1)[-1], pat) or fnmatch.fnmatch(p, pat):
                return True
        elif _glob_to_regex(pat).match(p) or _glob_to_regex(pat.rstrip("/") + "/**").match(p):
            return True
    return False


def count_code_lines(scc_by_file: list[dict[str, Any]], language: str, attr_patterns: list[str]) -> tuple[int, list[str]]:
    """Code lines of the target language from `scc --by-file --format json` output, plus the counted file paths."""
    wanted = SCC_LANGUAGES[language]
    total = 0
    files: list[str] = []
    for entry in scc_by_file:
        if entry.get("Name") not in wanted:
            continue
        for f in entry.get("Files", []):
            loc = str(f["Location"])
            if is_excluded(loc, attr_patterns):
                continue
            total += int(f["Code"])
            files.append(loc)
    return total, files


def prefilter_reasons(item: dict[str, Any], today: datetime.date, language: str) -> list[str]:
    """Rules decidable from the ranking metadata alone (no download). Empty list = still eligible."""
    reasons: list[str] = []
    if item["fork"]:
        reasons.append("fork")
    if item["is_template"]:
        reasons.append("template")
    if item["mirror"]:
        reasons.append("mirror")
    if item["language"] != language:
        reasons.append(f"primary language is {item['language']!r}, not {language!r}")
    if item["license_spdx"] not in ALLOWED_LICENSES:
        reasons.append(f"licence {item['license_spdx']!r} not in the allowed list")
    if not item["archived"]:
        pushed = datetime.date.fromisoformat(str(item["pushed_at"])[:10])
        if (today - pushed).days > ACTIVITY_DAYS:
            reasons.append(f"inactive: last push {pushed.isoformat()}")
    return reasons


def measured_reasons(code_lines: int, parse_rate: float, parsed: int, total: int) -> list[str]:
    """Rules decidable only after measuring. `total == 0` (no countable files) is a rejection, never a pass."""
    reasons: list[str] = []
    if total == 0:
        return ["no countable target-language files"]
    if code_lines < LOC_MIN:
        reasons.append(f"code lines {code_lines} < {LOC_MIN}")
    if code_lines > LOC_MAX:
        reasons.append(f"code lines {code_lines} > {LOC_MAX}")
    if parse_rate < MIN_PARSE_RATE:
        reasons.append(f"parse rate {parsed}/{total} = {parse_rate:.2f} < {MIN_PARSE_RATE}")
    return reasons
