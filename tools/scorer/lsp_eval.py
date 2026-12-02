"""Run an LSP server over the fixtures and write results.json for score.py.

usage: lsp_eval.py <lang py|ts> <fixtures dir> <out.json> -- <server cmd...>
Columns: score.py uses code points; LSP uses UTF-16 -> converted both ways.
"""

import json
import subprocess
import sys
import threading
from pathlib import Path
from typing import IO, Any
from urllib.parse import quote, unquote, urlparse

from score import resolve


def u16(text: str, cp_col: int) -> int:
    return len(text[:cp_col].encode("utf-16-le")) // 2


def from_u16(text: str, col: int) -> int:
    n = 0
    for i, ch in enumerate(text):
        if n >= col:
            return i
        n += len(ch.encode("utf-16-le")) // 2
    return len(text)


class Lsp:
    def __init__(self, cmd, root: Path):
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.id = 0
        self.lock = threading.Lock()
        self.root = root

    def _stdin(self) -> IO[bytes]:
        if self.p.stdin is None:
            raise RuntimeError("server stdin is not a pipe")
        return self.p.stdin

    def _stdout(self) -> IO[bytes]:
        if self.p.stdout is None:
            raise RuntimeError("server stdout is not a pipe")
        return self.p.stdout

    def _send(self, msg: dict[str, Any]) -> None:
        b = json.dumps(msg).encode()
        stdin = self._stdin()
        stdin.write(b"Content-Length: %d\r\n\r\n" % len(b) + b)
        stdin.flush()

    def _read(self) -> dict[str, Any]:
        n = 0
        stdout = self._stdout()
        while True:
            line = stdout.readline()
            if not line:
                raise EOFError("server closed")
            if line in (b"\r\n", b"\n"):
                break
            if line.lower().startswith(b"content-length"):
                n = int(line.split(b":")[1])
        return json.loads(stdout.read(n))

    def request(self, method, params):
        self.id += 1
        rid = self.id
        self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        while True:
            m = self._read()
            if "method" in m and "id" in m:  # server->client request
                self._send(
                    {
                        "jsonrpc": "2.0",
                        "id": m["id"],
                        "result": None if m["method"] != "workspace/configuration" else [{}] * len(m["params"].get("items", [])),
                    }
                )
            elif m.get("id") == rid:
                if "error" in m:
                    raise RuntimeError(f"LSP error for {method}: {m['error']}")
                return m.get("result")

    def notify(self, method, params):
        self._send({"jsonrpc": "2.0", "method": method, "params": params})


def main():
    lang, fx, out = sys.argv[1], Path(sys.argv[2]).resolve(), sys.argv[3]
    cmd = sys.argv[sys.argv.index("--") + 1 :]
    labels = json.loads((fx / "labels.json").read_text(encoding="utf-8"))
    syms = [s for s in labels["symbols"] if s["lang"] == lang]
    ext = {"py": ".py", "ts": ".ts"}[lang]
    roots = sorted({str(fx / lang / Path(s["def"]["file"]).parts[1]) for s in syms})
    results = {}
    for root in roots:
        rootp = Path(root)
        cli = Lsp(cmd, rootp)

        def uri(p: Path | str) -> str:
            return "file://" + quote(str(p))

        cli.request(
            "initialize",
            {
                "processId": None,
                "rootUri": uri(rootp),
                "workspaceFolders": [{"uri": uri(rootp), "name": "w"}],
                "capabilities": {"textDocument": {"definition": {}, "references": {}}, "workspace": {"configuration": True}},
            },
        )
        cli.notify("initialized", {})
        files = [p for p in rootp.rglob("*") if p.suffix == ext]
        for p in files:
            cli.notify(
                "textDocument/didOpen",
                {
                    "textDocument": {
                        "uri": uri(p),
                        "languageId": {"py": "python", "ts": "typescript"}[lang],
                        "version": 1,
                        "text": p.read_text(encoding="utf-8"),
                    }
                },
            )
        import time

        time.sleep(float(__import__("os").environ.get("LSP_WARMUP", "3")))
        for s in syms:
            if not str(fx / s["def"]["file"]).startswith(root + "/"):
                continue
            d = resolve(fx, s["def"])
            occ = [d] + [resolve(fx, r) for r in s["refs"]] + [resolve(fx, r) for r in s.get("alias_refs", [])]
            res = {"definitions": {}, "references": None}

            def to_cp(loc):
                path = unquote(urlparse(loc["uri"]).path)
                try:
                    rel = str(Path(path).resolve().relative_to(fx))
                except ValueError:
                    rel = "EXTERNAL:" + path  # outside the fixtures (typeshed, libs): scores as wrong, never aborts the run
                try:
                    text = Path(path).read_text(encoding="utf-8").split("\n")[loc["range"]["start"]["line"]]
                except (OSError, UnicodeDecodeError):
                    text = ""
                return f"{rel}:{loc['range']['start']['line'] + 1}:{from_u16(text, loc['range']['start']['character'])}"

            def q(method, pos, extra=None, *, cli=cli):  # bind cli: not a late-bound loop variable
                f, ln, col = pos.rsplit(":", 2)
                text = (fx / f).read_text(encoding="utf-8").split("\n")[int(ln) - 1]
                params = {"textDocument": {"uri": uri(fx / f)}, "position": {"line": int(ln) - 1, "character": u16(text, int(col))}}
                if extra:
                    params.update(extra)
                return cli.request(method, params)

            for o in occ:
                r = q("textDocument/definition", o)
                r = r if isinstance(r, list) else ([r] if r else [])
                r = [{"uri": x.get("targetUri", x.get("uri")), "range": x.get("targetSelectionRange", x.get("range"))} for x in r]
                cands = list(dict.fromkeys(to_cp(x) for x in r))  # dedupe identical locations
                res["definitions"][o] = None if not cands else (cands[0] if len(cands) == 1 else cands)
            r = q("textDocument/references", d, {"context": {"includeDeclaration": False}})
            res["references"] = None if r is None else [to_cp(x) for x in r]
            results[s["id"]] = res
        cli.p.kill()
    missing = {s["id"] for s in syms} - set(results)
    if missing:  # a skipped symbol would otherwise score as a silent all-abstain
        raise RuntimeError(f"no results for symbols (root mismatch?): {sorted(missing)}")
    Path(out).write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
