"""Fetch pinned DEV-split Python repos and emit snapshot dirs + occurrence queries for the pyright-fs spike (CIB-22).

usage: python3 -I prepare_snapshots.py <repo-root> <cache-dir> <n-repos>

- Repos: dev split of corpus/split-Python.json joined with corpus/admitted-Python.json, ascending code_lines (mechanical).
- Tarballs via `gh api`; only regular *.py / *.pyi members are read (as bytes) and written under snapshot/; nothing is executed.
- Occurrences: ast Name/Attribute nodes (identifier token position), file path order then (line, col), first 300 per repo.
"""
import ast, hashlib, json, re, subprocess, sys, tarfile
from pathlib import Path

MAX_FILE = 2_000_000
MAX_OCC = 300
LINE_RE = re.compile(r"\r\n|\r|\n")


def u16(line: str, cp: int) -> int:
    return len(line[:cp].encode("utf-16-le")) // 2


def select(root: Path, n: int):
    split = json.loads((root / "corpus/split-Python.json").read_text())["repos"]
    adm = {x["full_name"]: x for x in json.loads((root / "corpus/admitted-Python.json").read_text())["admitted"]}
    dev = [x["full_name"] for x in split if x["split"] == "dev"]  # never heldout
    return sorted((adm[f]["code_lines"], f, adm[f]["pinned_sha"]) for f in dev)[:n]


def fetch(full: str, sha: str, dest: Path) -> str:
    tgz = dest / "repo.tar.gz"
    if not tgz.exists():
        with tgz.open("wb") as fh:
            subprocess.run(["gh", "api", f"repos/{full}/tarball/{sha}"], stdout=fh, check=True)
    return hashlib.sha256(tgz.read_bytes()).hexdigest()


def extract(tgz: Path, snap: Path) -> dict:
    files, skipped = {}, []
    with tarfile.open(tgz, "r:gz") as tf:
        for m in tf:
            if not m.isreg():
                continue  # no symlinks, hardlinks, devices
            rel = m.name.split("/", 1)[1] if "/" in m.name else ""
            parts = rel.split("/")
            if not rel or ".." in parts or rel.startswith("/") or not rel.endswith((".py", ".pyi")):
                continue
            if m.size > MAX_FILE:
                skipped.append((rel, "too-large"))
                continue
            data = tf.extractfile(m).read()
            try:
                text = data.decode("utf-8")
            except UnicodeDecodeError:
                skipped.append((rel, "not-utf8"))
                continue
            if "\x00" in text:
                skipped.append((rel, "nul"))
                continue
            out = snap / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(data)
            files[rel] = text
    return {"files": files, "skipped": skipped}


def occurrences(files: dict) -> list:
    occ = []
    for rel in sorted(files):
        if not rel.endswith(".py"):
            continue
        text = files[rel]
        try:
            tree = ast.parse(text)
        except (SyntaxError, ValueError, RecursionError):
            continue
        lines = LINE_RE.split(text)
        found = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Name):
                line, bcol, name = node.lineno, node.col_offset, node.id
                src = lines[line - 1]
                cp = len(src.encode("utf-8")[:bcol].decode("utf-8", "ignore"))
            elif isinstance(node, ast.Attribute):
                line = node.end_lineno
                name = node.attr
                src = lines[line - 1]
                end_cp = len(src.encode("utf-8")[: node.end_col_offset].decode("utf-8", "ignore"))
                cp = end_cp - len(name)
            else:
                continue
            if src[cp : cp + len(name)] != name:
                continue  # position not a plain identifier token (e.g. multi-line oddity)
            found.append((line, cp, name, type(node).__name__, u16(src, cp)))
        found.sort()
        for line, cp, name, kind, c16 in found:
            occ.append({"file": rel, "line": line - 1, "char": c16, "name": name, "kind": kind})
            if len(occ) >= MAX_OCC:
                return occ
    return occ


def main() -> None:
    root, cache, n = Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3])
    manifest = []
    for lines, full, sha in select(root, n):
        d = cache / full.replace("/", "__")
        snap = d / "snapshot"
        d.mkdir(parents=True, exist_ok=True)
        try:
            digest = fetch(full, sha, d)
        except subprocess.CalledProcessError as e:
            manifest.append({"repo": full, "sha": sha, "code_lines": lines, "status": f"fetch-failed: {e}"})
            continue
        if snap.exists():
            raise SystemExit(f"{snap} exists; remove it first (script never deletes)")
        ex = extract(d / "repo.tar.gz", snap)
        occ = occurrences(ex["files"])
        (d / "queries.json").write_text(json.dumps({"repo": full, "sha": sha, "occurrences": occ}))
        manifest.append({"repo": full, "dir": d.name, "sha": sha, "code_lines": lines, "tarball_sha256": digest,
                         "py_files": len(ex["files"]), "skipped": ex["skipped"], "occurrences": len(occ), "status": "ok"})
        print(manifest[-1]["repo"], manifest[-1]["py_files"], "files", len(occ), "occ", len(ex["skipped"]), "skipped")
    (cache / "manifest.json").write_text(json.dumps(manifest, indent=1))


main()
