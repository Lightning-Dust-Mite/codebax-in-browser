"""Fetch pinned corpus repositories into a cache outside the repository (docs/corpus/SAMPLING-PLAN.md slice 1).

Only source-like files of the target language plus a few configuration files are kept. Nothing in a fetched tree is ever
executed or installed; symlinks are skipped. `tree_hash` is a sha256 over the sorted (path, file sha256) pairs of the kept
files, because tarball bytes are not stable over time.
"""

import argparse
import datetime
import hashlib
import json
import os
import sys
import tarfile
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from corpus_eligibility_run import download_tarball

SOURCE_SUFFIXES = {
    "Python": (".py", ".pyi"),
    "TypeScript": (".ts", ".tsx", ".mts", ".cts"),
}
CONFIG_NAMES = ("pyproject.toml", ".gitattributes")
Downloader = Callable[[str, str, Path], None]


def default_cache() -> Path:
    return Path(os.environ.get("CBX_CORPUS_CACHE", str(Path.home() / ".cache" / "codebax-corpus")))


def keep(rel_path: str, language: str) -> bool:
    """True for source files of `language`, `tsconfig*.json`, `pyproject.toml` and `.gitattributes`."""
    if language not in SOURCE_SUFFIXES:
        raise ValueError(f"unsupported language {language!r}")
    name = rel_path.rsplit("/", 1)[-1]
    if name in CONFIG_NAMES:
        return True
    if name.startswith("tsconfig") and name.endswith(".json"):
        return True
    return name.endswith(SOURCE_SUFFIXES[language])


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def tree_hash(root: Path, rel_paths: list[str]) -> str:
    """sha256 over sorted `path NUL file-sha256 LF` records; independent of tarball bytes and file order."""
    h = hashlib.sha256()
    for rel in sorted(rel_paths):
        h.update(f"{rel}\0{file_sha256(root / rel)}\n".encode())
    return h.hexdigest()


def kept_files(top: Path, language: str) -> list[str]:
    """Relative POSIX paths of regular, non-symlink files to keep under `top`."""
    out: list[str] = []
    for dirpath, dirnames, filenames in os.walk(top, followlinks=False):
        dirnames[:] = [d for d in dirnames if not (Path(dirpath) / d).is_symlink()]
        for name in filenames:
            full = Path(dirpath) / name
            if full.is_symlink() or not full.is_file():
                continue
            rel = full.relative_to(top).as_posix()
            if keep(rel, language):
                out.append(rel)
    return sorted(out)


def safe_relative(member_name: str) -> str | None:
    """Drop the leading `<owner>-<repo>-<sha>/` directory; return None for empty, absolute or traversing paths."""
    parts = member_name.split("/")[1:]
    if not parts or any(p in ("", ".", "..") for p in parts):
        return None
    return "/".join(parts)


def extract_kept(tarball: Path, dest: Path, language: str) -> list[str]:
    """Write only regular files that `keep` selects. Links, devices and everything else are never created, so a hostile
    or merely unusual archive (absolute symlinks, traversal names) cannot abort or escape the extraction."""
    written: list[str] = []
    with tarfile.open(tarball) as tf:
        for member in tf:
            if not member.isreg():
                continue
            rel = safe_relative(member.name)
            if rel is None or not keep(rel, language):
                continue
            src = tf.extractfile(member)
            if src is None:
                continue
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            with src, open(target, "wb") as out:
                out.write(src.read())
            written.append(rel)
    return sorted(written)


def cache_tree(cache: Path, full_name: str, sha: str) -> Path:
    owner, name = full_name.split("/", 1)
    return cache / f"{owner}__{name}" / sha / "tree"


def fetch(
    full_name: str,
    sha: str,
    language: str,
    cache: Path,
    today: datetime.date,
    downloader: Downloader = download_tarball,
) -> dict[str, Any]:
    """Return the fetch record; reuse the cached tree when its recomputed hash matches the recorded one."""
    tree = cache_tree(cache, full_name, sha)
    record_path = tree.parent / "record.json"
    if tree.is_dir() and record_path.is_file():
        record: dict[str, Any] = json.loads(record_path.read_text(encoding="utf-8"))
        files = kept_files(tree, language)
        if record.get("tree_hash") == tree_hash(tree, files):
            return record
        raise RuntimeError(f"cached tree for {full_name}@{sha} does not match its recorded hash; refusing to reuse it")
    with tempfile.TemporaryDirectory(prefix="cbx-fetch-") as tmp:
        tarball = Path(tmp) / "src.tar.gz"
        downloader(full_name, sha, tarball)
        tree.mkdir(parents=True, exist_ok=False)
        files = extract_kept(tarball, tree, language)
    record = {
        "full_name": full_name,
        "sha": sha,
        "language": language,
        "files": len(files),
        "bytes": sum((tree / r).stat().st_size for r in files),
        "tree_hash": tree_hash(tree, files),
        "fetched_on": today.isoformat(),
    }
    record_path.write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    return record


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("admitted", help="corpus/admitted-<language>.json")
    ap.add_argument("--only", help="comma-separated full_names (default: all)")
    ap.add_argument("--cache", default=str(default_cache()))
    args = ap.parse_args(argv)
    frozen = json.loads(Path(args.admitted).read_text(encoding="utf-8"))
    wanted = set(args.only.split(",")) if args.only else None
    records = [
        fetch(r["full_name"], r["pinned_sha"], frozen["language"], Path(args.cache), datetime.date.today())
        for r in frozen["admitted"]
        if wanted is None or r["full_name"] in wanted
    ]
    print(json.dumps({"language": frozen["language"], "records": records}, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
