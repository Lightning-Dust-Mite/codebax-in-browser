"""Protocol step 3: decide eligibility for a batch of ranked candidates, mechanically and in rank order.

usage: corpus_eligibility_run.py <language> <ranking.json> <start> <count> <out.json> --scc <path> --ts-dir <dir>
(--ts-dir is a directory that contains node_modules/typescript)

Network: authenticated `gh` only. Downloaded sources are untrusted data: they are extracted with tarfile's `data` filter into a temporary
directory, only READ (scc, ast.parse, TypeScript transpile diagnostics), never executed or installed, and the directory is removed.
The split is neither computed nor shown here (protocol step 3).
"""

import argparse
import ast
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path
from typing import Any

from corpus_eligibility import SIZE_CAP_KB, count_code_lines, measured_reasons, parse_gitattributes, prefilter_reasons

MAX_PARSE_BYTES = 2_000_000
LICENSE_FILE = re.compile(r"^(LICENSE|LICENCE|COPYING)(\.[A-Za-z]+)?$", re.IGNORECASE)


def gh_json(*args: str) -> Any:
    out = subprocess.run(["gh", "api", *args], capture_output=True, text=True, check=False)
    if out.returncode != 0:
        raise RuntimeError(f"gh api {' '.join(args)[:120]} failed: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout)


def download_tarball(full_name: str, sha: str, dest: Path) -> None:
    with open(dest, "wb") as f:
        out = subprocess.run(["gh", "api", f"repos/{full_name}/tarball/{sha}"], stdout=f, stderr=subprocess.PIPE, check=False)
    if out.returncode != 0:
        raise RuntimeError(f"tarball download failed: {out.stderr.decode()[:300]}")


def extract(tarball: Path, dest: Path) -> Path:
    """Extract with the `data` filter (rejects absolute paths, traversal, special files); return the single top-level directory."""
    with tarfile.open(tarball) as tf:
        tf.extractall(dest, filter="data")
    tops = [p for p in dest.iterdir() if p.is_dir()]
    if len(tops) != 1:
        raise RuntimeError(f"expected one top-level directory, found {len(tops)}")
    return tops[0]


def python_parse_rate(root: Path, files: list[str]) -> tuple[int, list[str]]:
    parsed, failed = 0, []
    for rel in files:
        try:
            p = root / rel
            if p.stat().st_size > MAX_PARSE_BYTES:
                raise ValueError("file too large")
            ast.parse(p.read_text(encoding="utf-8", errors="strict"), filename=rel)
            parsed += 1
        except (SyntaxError, ValueError, RecursionError, MemoryError, UnicodeDecodeError, OSError):
            failed.append(rel)
    return parsed, failed[:50]


def typescript_parse_rate(root: Path, files: list[str], ts_dir: str) -> tuple[int, list[str], str]:
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(files, f)
        list_path = f.name
    try:
        script = str(Path(__file__).with_name("ts_parse_rate.ts"))
        env = {**os.environ, "TS_MODULE_DIR": ts_dir, "NODE_NO_WARNINGS": "1"}
        out = subprocess.run(["node", script, str(root), list_path], capture_output=True, text=True, env=env, check=False, timeout=600)
        if out.returncode != 0:
            raise RuntimeError(f"ts_parse_rate failed: {out.stderr.strip()[:300]}")
        data = json.loads(out.stdout)
        return int(data["parsed"]), list(data["failed"]), str(data["tsVersion"])
    finally:
        os.unlink(list_path)


def root_commit(full_name: str, default_branch: str) -> str:
    """Root commit SHA via the commits listing (last page of per_page=1)."""
    out = subprocess.run(
        ["gh", "api", "-i", f"repos/{full_name}/commits?per_page=1&sha={default_branch}"], capture_output=True, text=True, check=False
    )
    if out.returncode != 0:
        raise RuntimeError(f"commits listing failed: {out.stderr.strip()[:200]}")
    m = re.search(r'<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"', out.stdout)
    page = m.group(1) if m else "1"
    items = gh_json(f"repos/{full_name}/commits?per_page=1&page={page}&sha={default_branch}")
    return str(items[0]["sha"])


def evaluate(item: dict[str, Any], rank: int, language: str, scc: str, ts_dir: str, today: datetime.date) -> dict[str, Any]:
    rec: dict[str, Any] = {"rank": rank, "id": item["id"], "full_name": item["full_name"], "stars": item["stars"]}
    reasons = prefilter_reasons(item, today, language)
    if reasons:
        return {**rec, "eligible": False, "stage": "prefilter", "reasons": reasons}
    meta = gh_json(f"repos/{item['full_name']}")
    rec["size_kb"] = meta["size"]
    if int(meta["size"]) > SIZE_CAP_KB:
        return {
            **rec,
            "eligible": False,
            "stage": "unmeasured",
            "reasons": [f"repository size {meta['size']} KB > {SIZE_CAP_KB} KB cap (not downloaded; exceeds the LOC bound by assumption)"],
        }
    branch = str(meta["default_branch"])
    sha = str(gh_json(f"repos/{item['full_name']}/commits/{branch}")["sha"])
    rec.update(pinned_sha=sha, default_branch=branch, pinned_on=today.isoformat())
    tmp = Path(tempfile.mkdtemp(prefix="cbx-corpus-"))
    try:
        tarball = tmp / "src.tar.gz"
        download_tarball(item["full_name"], sha, tarball)
        root = extract(tarball, tmp / "x")
        license_files = sorted(p.name for p in root.iterdir() if p.is_file() and LICENSE_FILE.match(p.name))
        attrs = root / ".gitattributes"
        patterns = parse_gitattributes(attrs.read_text(encoding="utf-8", errors="replace")) if attrs.is_file() else []
        scc_out = subprocess.run([scc, "--by-file", "--format", "json", str(root)], capture_output=True, text=True, check=True)
        scc_data = json.loads(scc_out.stdout)
        # scc reports absolute paths; make them relative to the extracted root before filtering
        for entry in scc_data:
            for f in entry.get("Files", []):
                f["Location"] = os.path.relpath(f["Location"], root)
        loc, counted = count_code_lines(scc_data, language, patterns)
        if language == "Python":
            parsed, failed = python_parse_rate(root, counted)
            tool = f"python {sys.version.split()[0]}"
        else:
            parsed, failed, ts_version = typescript_parse_rate(root, counted, ts_dir)
            tool = f"typescript {ts_version}"
        total = len(counted)
        rate = parsed / total if total else 0.0
        reasons = measured_reasons(loc, rate, parsed, total)
        if not license_files:
            reasons.append("no LICENSE/LICENCE/COPYING file at the pinned SHA")
        rec.update(
            code_lines=loc,
            files_counted=total,
            parsed=parsed,
            parse_rate=round(rate, 4),
            parse_tool=tool,
            license_files=license_files,
            gitattributes_patterns=patterns,
            unparsed_sample=failed[:10],
        )
        if reasons:
            return {**rec, "eligible": False, "stage": "measured", "reasons": reasons}
        rec["root_commit"] = root_commit(item["full_name"], branch)
        return {**rec, "eligible": True, "stage": "measured", "reasons": []}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("language", choices=["Python", "TypeScript"])
    ap.add_argument("ranking")
    ap.add_argument("start", type=int)
    ap.add_argument("count", type=int)
    ap.add_argument("out")
    ap.add_argument("--scc", required=True)
    ap.add_argument("--ts-dir", required=True)
    a = ap.parse_args()
    if os.path.exists(a.out):
        sys.exit(f"{a.out} exists: eligibility decisions are append-only per batch; choose a new file")
    ranking = json.loads(Path(a.ranking).read_text(encoding="utf-8"))["ranking"]
    today = datetime.datetime.now(datetime.UTC).date()
    scc_version = subprocess.run([a.scc, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    results = []
    for i in range(a.start, min(a.start + a.count, len(ranking))):
        try:
            rec = evaluate(ranking[i], i + 1, a.language, a.scc, a.ts_dir, today)
        except Exception as e:  # noqa: BLE001 - a candidate that cannot be measured is recorded as such, never silently skipped
            rec = {
                "rank": i + 1,
                "id": ranking[i]["id"],
                "full_name": ranking[i]["full_name"],
                "eligible": False,
                "stage": "error",
                "reasons": [f"measurement error: {e}"],
            }
        results.append(rec)
        print(
            f"{rec['rank']:4d} {rec['full_name']:45s} {'ELIGIBLE' if rec['eligible'] else 'rejected'} {'; '.join(rec['reasons'])[:90]}",
            flush=True,
        )
        Path(a.out + ".partial").write_text(json.dumps({"results": results}, indent=1) + "\n", encoding="utf-8")
    record = {
        "protocol": "docs/corpus/PROTOCOL.md v1 step 3",
        "language": a.language,
        "date": today.isoformat(),
        "scc_version": scc_version,
        "ranking_file": a.ranking,
        "start": a.start,
        "count": a.count,
        "results": results,
    }
    Path(a.out).write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    os.unlink(a.out + ".partial")


if __name__ == "__main__":
    main()
