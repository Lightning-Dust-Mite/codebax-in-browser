"""Emit queries.json for a browser harness: per project root, files + occurrence positions (1-based line/col, code points)."""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "scorer"))
from score import resolve

fx = Path(sys.argv[1]).resolve(); lang = sys.argv[2]; ext = {"py": ".py", "ts": ".ts"}[lang]
labels = json.loads((fx / "labels.json").read_text(encoding="utf-8"))
projects = {}
for s in labels["symbols"]:
    if s["lang"] != lang:
        continue
    proj = "/".join(s["def"]["file"].split("/")[:2])
    p = projects.setdefault(proj, {"files": {}, "symbols": []})
    d = resolve(fx, s["def"])
    occ = [d] + [resolve(fx, r) for r in s["refs"]]
    p["symbols"].append({"id": s["id"], "def": d, "occ": occ})
    for f in (fx / proj).rglob("*"):
        if f.is_file() and f.suffix in (ext, ".pyi", ".toml", ".json"):
            p["files"][str(f.relative_to(fx))] = f.read_text(encoding="utf-8")
print(json.dumps(projects, ensure_ascii=False))
