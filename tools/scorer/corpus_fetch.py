"""Fetch pinned corpus repositories into a cache outside the repository (docs/corpus/SAMPLING-PLAN.md slice 1).

Only source-like files of the target language plus a few configuration files are kept; the kept set is a deliberate
SUPERSET of what the eligibility line count used (vendored, generated and `node_modules` trees are fetched too). The scan
scope, which applies `corpus_eligibility.is_excluded`, is decided later (plan slice 7) and recorded then. Nothing in a
fetched tree is ever executed or installed. Symlinks, links, devices and non-regular members are never created.

Cache layout: `<cache>/<owner>__<name>/<sha>/<language>/{tree,record.json}`. A tree appears only by atomic rename of a fully
extracted temporary directory, and `record.json` is written atomically, so a crash never leaves a state that wedges later
fetches; a tree without a record is refused with a message, never deleted. Consumers must read a tree through
`kept_files`, which is also what `tree_hash` covers (extra non-kept files or links in the tree are not part of the hash).
`tree_hash` is a sha256 over the sorted (path, file sha256) pairs because tarball bytes are not stable over time.
"""

import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import sys
import tarfile
import tempfile
import unicodedata
from collections.abc import Callable
from pathlib import Path
from typing import Any

from corpus_eligibility_run import download_tarball
from corpus_split import normalize

SOURCE_SUFFIXES = {
    "Python": (".py", ".pyi"),
    "TypeScript": (".ts", ".tsx", ".mts", ".cts"),
}
CONFIG_NAMES = ("pyproject.toml", ".gitattributes")
MAX_FILE_BYTES = 20_000_000
MAX_TOTAL_BYTES = 2_000_000_000
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
Downloader = Callable[[str, str, Path], None]


class ArchiveRejected(ValueError):
    """The archive cannot be represented faithfully (duplicate or colliding member names, total size over the bound)."""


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
    """Drop the leading `<owner>-<repo>-<sha>/` directory; return None for empty or traversing paths.

    A leading `/` makes the first segment empty, which is then treated as the (dropped) top-level directory, so
    `/etc/x.py` is extracted as `etc/x.py` inside the destination: harmless, and pinned by a test."""
    parts = member_name.split("/")[1:]
    if not parts or any(p in ("", ".", "..") for p in parts):
        return None
    return "/".join(parts)


def _collision_key(rel: str) -> str:
    return unicodedata.normalize("NFC", rel).casefold()


def register_name(files: dict[str, str], dirs: dict[str, str], rel: str) -> None:
    """Record `rel` or raise `ArchiveRejected` if it collides with an earlier name (O(depth) per name).

    `files` maps collision key -> spelling of every kept file; `dirs` maps collision key -> first spelling of every
    directory prefix. Collisions are judged after NFC normalisation and case folding, so a tree extracted on a
    case-insensitive filesystem has the same content and hash as on a case-sensitive one."""
    key = _collision_key(rel)
    if key in files:
        raise ArchiveRejected(f"duplicate or colliding member names: {files[key]!r} and {rel!r}")
    if key in dirs:
        raise ArchiveRejected(f"{rel!r} collides with directory {dirs[key]!r} as file versus directory")
    parts = rel.split("/")
    for n in range(1, len(parts)):
        prefix = "/".join(parts[:n])
        pkey = _collision_key(prefix)
        if pkey in files:
            raise ArchiveRejected(f"{rel!r} collides with file {files[pkey]!r} as file versus directory")
        first = dirs.setdefault(pkey, prefix)
        if first != prefix:
            raise ArchiveRejected(f"directory names collide: {first!r} and {prefix!r}")
    files[key] = rel


def extract_kept(tarball: Path, dest: Path, language: str) -> tuple[list[str], list[str]]:
    """Write only regular files that `keep` selects; return (written, skipped_oversize).

    Links, devices and everything else are never created. Names that would collide on a case-insensitive or
    normalising filesystem, repeated members, a name used both as file and directory prefix, and a total over
    `MAX_TOTAL_BYTES` reject the whole archive (`ArchiveRejected`) instead of silently overwriting. A single file over
    `MAX_FILE_BYTES` is skipped and reported. Content is streamed, never read whole into memory."""
    written: list[str] = []
    skipped: list[str] = []
    files: dict[str, str] = {}
    dirs: dict[str, str] = {}
    total = 0
    with tarfile.open(tarball) as tf:
        for member in tf:
            if not member.isreg():
                continue
            rel = safe_relative(member.name)
            if rel is None or not keep(rel, language):
                continue
            register_name(files, dirs, rel)
            if member.size > MAX_FILE_BYTES:
                skipped.append(rel)
                continue
            total += member.size
            if total > MAX_TOTAL_BYTES:
                raise ArchiveRejected(f"kept files exceed {MAX_TOTAL_BYTES} bytes")
            src = tf.extractfile(member)
            if src is None:
                continue
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            with src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
            written.append(rel)
    return sorted(written), sorted(skipped)


def cache_dir(cache: Path, full_name: str, sha: str, language: str) -> Path:
    """`<cache>/<owner>__<name>/<sha>/<language>`; inputs are validated because `--only` is user supplied."""
    normalize(full_name)
    if not SHA_RE.fullmatch(sha):
        raise ValueError(f"sha must be 40 lowercase hex characters, got {sha!r}")
    if language not in SOURCE_SUFFIXES:
        raise ValueError(f"unsupported language {language!r}")
    owner, name = full_name.split("/", 1)
    return cache / f"{owner}__{name}" / sha / language


def cache_tree(cache: Path, full_name: str, sha: str, language: str) -> Path:
    return cache_dir(cache, full_name, sha, language) / "tree"


def _write_json_atomically(path: Path, payload: dict[str, Any]) -> None:
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    tmp.write_text(json.dumps(payload, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def fetch(
    full_name: str,
    sha: str,
    language: str,
    cache: Path,
    today: datetime.date,
    downloader: Downloader = download_tarball,
) -> dict[str, Any]:
    """Return the fetch record; reuse a cached tree only when its recomputed hash matches the recorded one."""
    base = cache_dir(cache, full_name, sha, language)
    tree = base / "tree"
    record_path = base / "record.json"
    if record_path.is_file():
        try:
            record: dict[str, Any] = json.loads(record_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as e:
            raise RuntimeError(f"{record_path} is unreadable ({e}); inspect and remove {base} by hand") from e
        if record.get("tree_hash") != tree_hash(tree, kept_files(tree, language)):
            raise RuntimeError(f"cached tree for {full_name}@{sha} does not match its recorded hash; refusing to reuse it")
        return record
    if base.exists():
        raise RuntimeError(f"{base} exists without a record (an earlier fetch was interrupted); inspect and remove it by hand")
    base.parent.mkdir(parents=True, exist_ok=True)
    # The whole `<language>` directory (tree + record) is built in a staging directory and renamed into place once, so there
    # is no crash window between the tree and its record. A SIGKILL can leave a `staging-*` sibling: harmless, remove by hand.
    staging = Path(tempfile.mkdtemp(prefix="staging-", dir=base.parent))
    try:
        tarball = staging / "src.tar.gz"
        downloader(full_name, sha, tarball)
        extracted = staging / "tree"
        extracted.mkdir()
        _written, skipped = extract_kept(tarball, extracted, language)
        files = kept_files(extracted, language)
        record = {
            "full_name": full_name,
            "sha": sha,
            "language": language,
            "files": len(files),
            "bytes": sum((extracted / r).stat().st_size for r in files),
            "skipped_oversize": skipped,
            "tree_hash": tree_hash(extracted, files),
            "fetched_on": today.isoformat(),
        }
        tarball.unlink()
        _write_json_atomically(staging / "record.json", record)
        os.replace(staging, base)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return record


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("admitted", help="corpus/admitted-<language>.json")
    ap.add_argument("--only", help="comma-separated full_names (default: all)")
    ap.add_argument("--cache", default=str(default_cache()))
    args = ap.parse_args(argv)
    frozen = json.loads(Path(args.admitted).read_text(encoding="utf-8"))
    wanted = set(args.only.split(",")) if args.only else None
    today = datetime.datetime.now(datetime.UTC).date()
    records: list[dict[str, Any]] = []
    failed = False
    for r in frozen["admitted"]:
        if wanted is not None and r["full_name"] not in wanted:
            continue
        try:
            records.append(fetch(r["full_name"], r["pinned_sha"], frozen["language"], Path(args.cache), today))
        except (ArchiveRejected, RuntimeError, OSError, ValueError) as e:
            failed = True
            records.append({"full_name": r["full_name"], "sha": r["pinned_sha"], "error": str(e)})
    print(json.dumps({"language": frozen["language"], "records": records}, indent=1))
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main(sys.argv[1:])
