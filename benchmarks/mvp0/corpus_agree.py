"""Real-repo agreement study for Python analyzers (no ground truth claimed).
For every Name/Attribute occurrence in a pinned repo's src/, ask each analyzer (LSP) for the definition; report agreement,
abstentions and the list of disagreements for MANUAL adjudication.
usage: corpus_agree.py <repo dir> <src subdir> <out.json> -- name=cmd... (cmd words joined by '|')"""
import ast, json, sys, time
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "scorer"))
from lsp_eval import Lsp, u16, from_u16
from urllib.parse import quote, unquote, urlparse

repo = Path(sys.argv[1]).resolve(); sub = sys.argv[2]; out = sys.argv[3]
engines = dict(a.split("=", 1) for a in sys.argv[sys.argv.index("--") + 1:])
files = sorted((repo / sub).rglob("*.py"))
occ = []  # (rel, line1, col_cp, name)
for f in files:
    src = f.read_text(encoding="utf-8"); tree = ast.parse(src); lines = src.splitlines()
    rel = str(f.relative_to(repo))
    for n in ast.walk(tree):
        if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
            occ.append((rel, n.lineno, n.col_offset, n.id))  # col_offset is UTF-8 bytes
        elif isinstance(n, ast.Attribute):
            # attr name position: end of node minus len(attr)
            occ.append((rel, n.end_lineno, n.end_col_offset - len(n.attr.encode()), n.attr))
def cp(rel, line, bcol):
    t = (repo / rel).read_text(encoding="utf-8").splitlines()[line - 1]
    return len(t.encode()[:bcol].decode(errors="ignore"))
occ = [(r, l, cp(r, l, c), nme) for r, l, c, nme in occ]
res = {}
uri = lambda p: "file://" + quote(str(p))
for name, cmd in engines.items():
    cli = Lsp(cmd.split("|"), repo); t0 = time.time()
    cli.request("initialize", {"processId": None, "rootUri": uri(repo), "workspaceFolders": [{"uri": uri(repo), "name": "w"}], "capabilities": {"textDocument": {"definition": {}}, "workspace": {"configuration": True}}})
    cli.notify("initialized", {})
    for f in files: cli.notify("textDocument/didOpen", {"textDocument": {"uri": uri(f), "languageId": "python", "version": 1, "text": f.read_text(encoding="utf-8")}})
    time.sleep(4)
    r = {}
    for rel, line, col, nme in occ:
        text = (repo / rel).read_text(encoding="utf-8").splitlines()[line - 1]
        x = cli.request("textDocument/definition", {"textDocument": {"uri": uri(repo / rel)}, "position": {"line": line - 1, "character": u16(text, col)}})
        x = x if isinstance(x, list) else ([x] if x else [])
        x = [{"uri": y.get("targetUri", y.get("uri")), "range": y.get("targetSelectionRange", y.get("range"))} for y in x]
        if not x: r[f"{rel}:{line}:{col}"] = None
        else:
            p = unquote(urlparse(x[0]["uri"]).path)
            try: rp = str(Path(p).resolve().relative_to(repo))
            except ValueError: rp = "EXTERNAL:" + Path(p).name  # stdlib/typeshed etc.
            r[f"{rel}:{line}:{col}"] = ("MULTI:" if len(x) > 1 else "") + f'{rp}:{x[0]["range"]["start"]["line"] + 1}'
    cli.p.kill(); res[name] = r; print(name, "done", round(time.time() - t0), "s", file=sys.stderr)
keys = [f"{r}:{l}:{c}" for r, l, c, _ in occ]; nm = {f"{r}:{l}:{c}": n for r, l, c, n in occ}
def key(v): return None if v is None else (v.split(":", 1)[1] if v.startswith("EXTERNAL:") is False and v.startswith("MULTI:") is False else v)
stats = {"occurrences": len(keys), "engines": list(engines)}
for e in engines: stats[f"{e}_resolved"] = sum(1 for k in keys if res[e][k] is not None); stats[f"{e}_external"] = sum(1 for k in keys if (res[e][k] or "").startswith("EXTERNAL:"))
inrepo = lambda v: v is not None and not v.startswith("EXTERNAL:")
dis = []
for k in keys:
    vals = {e: res[e][k] for e in engines}
    ir = {e: v for e, v in vals.items() if inrepo(v)}
    if len(set(ir.values())) > 1 or (ir and len(ir) < len(engines) and all(v is None for e, v in vals.items() if e not in ir) is False and any(v is None for v in vals.values())):
        dis.append({"at": k, "name": nm[k], **vals})
stats["inrepo_all_agree"] = sum(1 for k in keys if all(inrepo(res[e][k]) for e in engines) and len({res[e][k] for e in engines}) == 1)
stats["disagreements"] = len(dis)
json.dump({"stats": stats, "disagreements": dis, "results": res}, open(out, "w"), indent=1)
print(json.dumps(stats, indent=1))
