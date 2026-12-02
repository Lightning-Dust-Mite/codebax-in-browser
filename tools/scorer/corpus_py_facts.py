"""Analyzer-independent Python facts for corpus sampling (docs/corpus/SAMPLING-PLAN.md slice 2).

Definitions come from `ast`, candidate sites from `tokenize`. No type checker or language server is used. Columns are
0-based Unicode code points and `nth` is the index among the name-matching tokens of the raw line, exactly as in
`score.resolve`, so a site can be turned into a label location and back. Run on untrusted files: source is parsed, never
executed.
"""

import ast
import io
import keyword
import re
import tokenize
from pathlib import Path
from typing import Any, TypedDict


class Decl(TypedDict):
    sym_id: str
    name: str
    kind: str
    file: str
    line: int
    col_cp: int
    scope: str | list[int]
    flags: list[str]


class Site(TypedDict):
    file: str
    line: int
    col_cp: int
    nth: int
    token: str
    kind: str


class RepoFacts(TypedDict):
    decls: list[Decl]
    sites: list[Site]
    unparsed: list[str]


def _word_re(token: str) -> re.Pattern[str]:
    return re.compile(r"(?<![\w$])" + re.escape(token) + r"(?![\w$])")


def nth_of(line_text: str, token: str, col_cp: int) -> int:
    """Index of the token occurrence starting at `col_cp` among the name-matching tokens of the line (as score.resolve)."""
    for i, m in enumerate(_word_re(token).finditer(line_text)):
        if m.start() == col_cp:
            return i
    raise ValueError(f"{token!r} does not occur at column {col_cp}")


def _cp(line_text: str, utf8_col: int) -> int:
    """Convert an `ast` UTF-8 byte offset within a line to a code point column."""
    return len(line_text.encode("utf-8")[:utf8_col].decode("utf-8", errors="ignore"))


def _decorator_names(node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) -> list[str]:
    names: list[str] = []
    for d in node.decorator_list:
        target = d.func if isinstance(d, ast.Call) else d
        if isinstance(target, ast.Attribute):
            names.append(target.attr)
        elif isinstance(target, ast.Name):
            names.append(target.id)
    return names


class _Collector(ast.NodeVisitor):
    def __init__(self, file: str, lines: list[str]) -> None:
        self.file = file
        self.lines = lines
        self.decls: list[Decl] = []
        self.scopes: list[ast.AST] = []

    def _scope(self) -> str | list[int]:
        for node in reversed(self.scopes):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                return [node.lineno, node.end_lineno or node.lineno]
        return "module"

    def _in_class(self) -> bool:
        return bool(self.scopes) and isinstance(self.scopes[-1], ast.ClassDef)

    def _add(self, name: str, kind: str, line: int, col_cp: int, flags: set[str]) -> None:
        text = self.lines[line - 1] if 0 < line <= len(self.lines) else ""
        if any(ord(c) > 0xFFFF for c in text):
            flags.add("nonbmp_line")
        self.decls.append(
            {
                "sym_id": f"{self.file}:{line}:{col_cp}:{name}",
                "name": name,
                "kind": kind,
                "file": self.file,
                "line": line,
                "col_cp": col_cp,
                "scope": self._scope(),
                "flags": sorted(flags),
            }
        )

    def _def(self, node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef, kind: str) -> None:
        text = self.lines[node.lineno - 1]
        m = re.compile(r"\b(?:def|class)\s+(" + re.escape(node.name) + r")\b").search(text, _cp(text, node.col_offset))
        if m is not None:
            decos = _decorator_names(node)
            flags = {"decorated"} if decos else set()
            if "overload" in decos:
                flags.add("overload")
            if isinstance(node, ast.ClassDef) and (node.bases or node.keywords):
                flags.add("has_bases")
            if node.name.startswith("_"):
                flags.add("private")
            self._add(node.name, "method" if kind == "function" and self._in_class() else kind, node.lineno, m.start(1), flags)
        self.scopes.append(node)
        self.generic_visit(node)
        self.scopes.pop()

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._def(node, "function")

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._def(node, "function")

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self._def(node, "class")

    def visit_arg(self, node: ast.arg) -> None:
        text = self.lines[node.lineno - 1]
        self._add(node.arg, "parameter", node.lineno, _cp(text, node.col_offset), set())

    def visit_Name(self, node: ast.Name) -> None:
        if isinstance(node.ctx, ast.Store):
            text = self.lines[node.lineno - 1]
            kind = "attribute" if self._in_class() else "variable"
            self._add(node.id, kind, node.lineno, _cp(text, node.col_offset), set())

    def _import(self, node: ast.Import | ast.ImportFrom) -> None:
        for alias in node.names:
            if alias.name == "*":
                continue
            text = self.lines[alias.lineno - 1]
            col = _cp(text, alias.col_offset)
            bound = alias.asname or alias.name.split(".")[0]
            if alias.asname:
                m = re.compile(r"\bas\s+(" + re.escape(alias.asname) + r")\b").search(text, col)
                col = m.start(1) if m else col
            self._add(bound, "import", alias.lineno, col, {"imported"})

    def visit_Import(self, node: ast.Import) -> None:
        self._import(node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        self._import(node)


def py_decls(source: str, file: str) -> list[Decl]:
    tree = ast.parse(source)
    collector = _Collector(file, source.split("\n"))
    collector.visit(tree)
    return collector.decls


def _all_entries(tree: ast.AST) -> set[tuple[int, int]]:
    """(line, utf8 col) of string constants inside `__all__ = [...]` / `(...)` assignments."""
    out: set[tuple[int, int]] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__all__" for t in node.targets):
            if isinstance(node.value, (ast.List, ast.Tuple)):
                for elt in node.value.elts:
                    if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                        out.add((elt.lineno, elt.col_offset))
    return out


def py_sites(source: str, file: str) -> list[Site]:
    """NAME tokens (identifiers and attribute names) plus `__all__` string entries, with raw-line `nth`."""
    lines = source.split("\n")
    sites: list[Site] = []
    prev: tokenize.TokenInfo | None = None
    for tok in tokenize.generate_tokens(io.StringIO(source).readline):
        if tok.type == tokenize.NAME and not keyword.iskeyword(tok.string):
            row, col = tok.start
            kind = "attr" if prev is not None and prev.string == "." else "ident"
            sites.append(
                {
                    "file": file,
                    "line": row,
                    "col_cp": col,
                    "nth": nth_of(lines[row - 1], tok.string, col),
                    "token": tok.string,
                    "kind": kind,
                }
            )
        if tok.type not in (tokenize.NL, tokenize.COMMENT):
            prev = tok
    tree = ast.parse(source)
    for line, utf8_col in sorted(_all_entries(tree)):
        text = lines[line - 1]
        start = _cp(text, utf8_col)
        quote = text[start]
        end = text.index(quote, start + 1)
        name = text[start + 1 : end]
        if name.isidentifier():
            col = start + 1
            sites.append({"file": file, "line": line, "col_cp": col, "nth": nth_of(text, name, col), "token": name, "kind": "all_entry"})
    return sorted(sites, key=lambda s: (s["line"], s["col_cp"]))


def py_facts(root: Path, files: list[str]) -> RepoFacts:
    """Facts for `files` (relative POSIX paths) under `root`; files that fail to decode or parse are listed, not dropped."""
    decls: list[Decl] = []
    sites: list[Site] = []
    unparsed: list[str] = []
    for rel in files:
        try:
            source = (root / rel).read_text(encoding="utf-8")
            file_decls = py_decls(source, rel)
            file_sites = py_sites(source, rel)
        except (UnicodeDecodeError, SyntaxError, ValueError, tokenize.TokenError, RecursionError, MemoryError):
            unparsed.append(rel)
            continue
        decls += file_decls
        sites += file_sites
    return {"decls": decls, "sites": sites, "unparsed": sorted(unparsed)}


def summarize(facts: RepoFacts) -> dict[str, Any]:
    by_kind: dict[str, int] = {}
    for d in facts["decls"]:
        by_kind[d["kind"]] = by_kind.get(d["kind"], 0) + 1
    return {"decls": len(facts["decls"]), "sites": len(facts["sites"]), "unparsed": len(facts["unparsed"]), "by_kind": by_kind}
