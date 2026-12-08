"""Gate B corpus v2 Freeze 2: DATA-ONLY collection of pinned trees and config data (docs/engineering/GATE-B-CORPUS-V2-PLAN.md section 6).

Token-less public reads of `https://codeload.github.com/<owner>/<repo>/tar.gz/<sha>` (curl, no credentials, no API quota). One download per
repository feeds BOTH the corpus tree (`corpus_fetch.fetch`, cache layout `<cache>/<owner>__<name>/<sha>/TypeScript/{tree,record.json}`)
and the config data (`config-data/` + `config-data.record.json`: `package.json`, `pnpm-workspace.yaml` and non-lockfile `*.json`, the
construction of `docs/engineering/evidence/CIB-23/complete-bucket-config-data/fetch_config_data.py.txt`). Safe extraction only (regular
members, no links, normalised relative names, per-file and total caps, collision refusal). Nothing extracted is ever executed, installed or
built. Requests are paced, every request is logged (repo, sha, purpose, HTTP code, bytes, seconds), and the run aborts after repeated
403/429. No label, accuracy datum or scorer output is read.
"""

import datetime
import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import corpus_fetch

MAX_TARBALL = 400_000_000
MAX_FILE = 1_000_000
MAX_TOTAL = 60_000_000
CURL_TIMEOUT_S = 600
PACE_S = 2.0
MAX_CONSECUTIVE_LIMITED = 2
LIMITED_CODES = (403, 429)
Runner = Callable[..., Any]


class RateLimited(RuntimeError):
    """Repeated 403/429 from the public host: the run stops instead of retrying."""


class ConfigDataRejected(ValueError):
    """The archive cannot be represented faithfully (colliding names, total cap)."""


def codeload_url(full_name: str, sha: str) -> str:
    owner, name = full_name.split("/", 1)
    return f"https://codeload.github.com/{owner}/{name}/tar.gz/{sha}"


def wanted(rel: str) -> bool:
    """Config-data selection: `pnpm-workspace.yaml` and non-lockfile `*.json` outside `node_modules`."""
    parts = rel.split("/")
    name = parts[-1]
    if "node_modules" in parts:
        return False
    if name == "pnpm-workspace.yaml":
        return True
    if not name.endswith(".json"):
        return False
    return not (name in ("package-lock.json", "npm-shrinkwrap.json") or name.endswith("-lock.json"))


def extract_config_data(tarball: Path, out: Path) -> tuple[list[str], list[str], int]:
    """Write the wanted regular members under `out`; return (written, skipped_oversize, total_bytes)."""
    total = 0
    written: list[str] = []
    skipped: list[str] = []
    seen: set[str] = set()
    with tarfile.open(tarball) as tf:
        for m in tf:
            if not m.isreg():
                continue
            parts = m.name.split("/")[1:]
            if not parts or any(p in ("", ".", "..") for p in parts):
                continue
            rel = "/".join(parts)
            if not wanted(rel):
                continue
            if rel.casefold() in seen:
                raise ConfigDataRejected(f"colliding name {rel}")
            seen.add(rel.casefold())
            if m.size > MAX_FILE:
                skipped.append(rel)
                continue
            total += m.size
            if total > MAX_TOTAL:
                raise ConfigDataRejected("total cap")
            src = tf.extractfile(m)
            if src is None:
                continue
            tgt = out / rel
            tgt.parent.mkdir(parents=True, exist_ok=True)
            with src, open(tgt, "wb") as o:
                shutil.copyfileobj(src, o)
            written.append(rel)
    return sorted(written), sorted(skipped), total


def data_hash(root: Path, rels: list[str]) -> str:
    h = hashlib.sha256()
    for rel in sorted(rels):
        h.update(f"{rel}\0{hashlib.sha256((root / rel).read_bytes()).hexdigest()}\n".encode())
    return h.hexdigest()


class NetworkLog:
    """Every request of a run, in order, plus pacing and the consecutive 403/429 abort rule."""

    def __init__(self, pace_s: float = PACE_S, sleep: Callable[[float], None] = time.sleep) -> None:
        self.entries: list[dict[str, Any]] = []
        self.pace_s = pace_s
        self.sleep = sleep
        self._limited_run = 0

    def pace(self) -> None:
        if self.entries:
            self.sleep(self.pace_s)

    def record(self, entry: dict[str, Any]) -> None:
        self.entries.append(entry)
        self._limited_run = self._limited_run + 1 if entry.get("http_code") in LIMITED_CODES else 0
        if self._limited_run >= MAX_CONSECUTIVE_LIMITED:
            raise RateLimited(f"{self._limited_run} consecutive 403/429 responses; aborting the run")


def make_downloader(log: NetworkLog, keep_dir: Path, purpose: str, run: Runner = subprocess.run) -> corpus_fetch.Downloader:
    """A `corpus_fetch` downloader over token-less curl. A copy of each tarball is kept in `keep_dir` for the config-data pass."""

    def download(full_name: str, sha: str, dest: Path) -> None:
        log.pace()
        t0 = time.monotonic()
        url = codeload_url(full_name, sha)
        cmd = [
            "curl",
            "-sSL",
            "--max-time",
            str(CURL_TIMEOUT_S),
            "--max-filesize",
            str(MAX_TARBALL),
            "-o",
            str(dest),
            "-w",
            "%{http_code}",
            url,
        ]
        r = run(cmd, capture_output=True, text=True, check=False)
        try:
            code = int((r.stdout or "").strip()[-3:])
        except ValueError:
            code = 0
        size = dest.stat().st_size if dest.is_file() else 0
        entry = {
            "repo": full_name,
            "sha": sha,
            "purpose": purpose,
            "url": url,
            "http_code": code,
            "bytes": size,
            "seconds": round(time.monotonic() - t0, 2),
            "at": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
            "curl_rc": r.returncode,
        }
        log.record(entry)
        if code != 200 or r.returncode != 0:
            raise RuntimeError(f"download failed http={code} rc={r.returncode} {(r.stderr or '')[:200]}")
        keep_dir.mkdir(parents=True, exist_ok=True)
        target = keep_dir / f"{full_name.replace('/', '__')}__{sha}.tar.gz"
        if dest.resolve() != target.resolve():
            shutil.copyfile(dest, target)

    return download


def collect(
    full_name: str,
    sha: str,
    language: str,
    cache: Path,
    today: datetime.date,
    log: NetworkLog,
    keep_dir: Path,
    run: Runner = subprocess.run,
) -> dict[str, Any]:
    """Ensure the corpus tree record AND the config data of `(full_name, sha)` exist in the cache; return both records.

    A repository whose tree is already cached needs one download for the config data only; an uncached one needs one download for both.
    """
    base = corpus_fetch.cache_dir(cache, full_name, sha, language)
    kept = keep_dir / f"{full_name.replace('/', '__')}__{sha}.tar.gz"
    tree_cached = (base / "record.json").is_file()
    tree_rec = corpus_fetch.fetch(full_name, sha, language, cache, today, make_downloader(log, keep_dir, "tree+config-data", run))
    dest = base / "config-data"
    rec_path = base / "config-data.record.json"
    try:
        if dest.exists():
            return {"tree": tree_rec, "config_data": json.loads(rec_path.read_text(encoding="utf-8")), "tree_was_cached": tree_cached}
        if not kept.is_file():
            keep_dir.mkdir(parents=True, exist_ok=True)
            make_downloader(log, keep_dir, "config-data", run)(full_name, sha, kept)
        stage = Path(tempfile.mkdtemp(prefix="cfg-staging-", dir=base))
        try:
            out = stage / "data"
            out.mkdir()
            written, skipped, total = extract_config_data(kept, out)
            rec = {
                "full_name": full_name,
                "sha": sha,
                "files": len(written),
                "bytes": total,
                "skipped_oversize": skipped,
                "tarball_bytes": kept.stat().st_size,
                "data_hash": data_hash(out, written),
                "package_json": sum(1 for w in written if w.endswith("package.json")),
                "pnpm_workspace_yaml": [w for w in written if w.endswith("pnpm-workspace.yaml")],
            }
            os.replace(out, dest)
            rec_path.write_text(json.dumps(rec, indent=1) + "\n", encoding="utf-8")
        finally:
            shutil.rmtree(stage, ignore_errors=True)
        return {"tree": tree_rec, "config_data": rec, "tree_was_cached": tree_cached}
    finally:
        kept.unlink(missing_ok=True)
