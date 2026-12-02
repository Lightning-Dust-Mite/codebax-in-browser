"""Analyzer-independent Python facts for corpus sampling (docs/corpus/SAMPLING-PLAN.md slice 2).

Definitions come from `ast`, candidate sites from `tokenize`. No type checker or language server is used. Columns are
0-based Unicode code points and `nth` is the index among the name-matching tokens of the raw line, exactly as in
`score.resolve`, so a site can be turned into a label location and back. Run on untrusted files: source is parsed, never
executed.
"""

import ast
import functools
import io
import keyword
import re
import sys
import tokenize
import unicodedata
import warnings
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


class ImportRec(TypedDict):
    """One imported name: `local` is the name it is bound to, `orig` the name in `module` (`None` for `import m`, `"*"` for
    `from m import *`, whose `local` is also `"*"`)."""

    file: str
    line: int
    col_cp: int
    local: str
    orig: str | None
    module: str
    level: int


class RepoFacts(TypedDict):
    python: str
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


_RUN = re.compile(r"[\w$]+")


def line_index(line_text: str) -> dict[str, list[int]]:
    """Start columns of every maximal `[\\w$]+` run, keyed by its text: the matches `score.resolve` would find, in one scan."""
    index: dict[str, list[int]] = {}
    for m in _RUN.finditer(line_text):
        index.setdefault(m.group(), []).append(m.start())
    return index


def nth_in_index(index: dict[str, list[int]], line_text: str, token: str, col_cp: int) -> int:
    """`nth_of` using a per-line index; falls back to the regex when the token is not a whole run (e.g. combining marks)."""
    starts = index.get(token)
    if starts is not None and col_cp in starts:
        return starts.index(col_cp)
    return nth_of(line_text, token, col_cp)


def parse_quietly(source: str) -> ast.AST:
    """`ast.parse` without the compiler's SyntaxWarnings (invalid escape sequences, `is` with a literal, ...): they
    describe the repository's code, not a fault of the extraction, and thousands would drown real diagnostics."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        return ast.parse(source)


@functools.lru_cache(maxsize=256)
def _encoded(line_text: str) -> bytes:
    return line_text.encode("utf-8")


@functools.lru_cache(maxsize=256)
def _has_astral(line_text: str) -> bool:
    return any(ord(c) > 0xFFFF for c in line_text)


def _cp(line_text: str, utf8_col: int) -> int:
    """Convert an `ast` UTF-8 byte offset within a line to a code point column (O(1) for ASCII lines, cached otherwise)."""
    if line_text.isascii():
        return utf8_col
    return len(_encoded(line_text)[:utf8_col].decode("utf-8", errors="ignore"))


def ident_at(text: str, col_cp: int) -> str:
    """The raw identifier starting at `col_cp`, including combining marks (`\\w` alone stops at them)."""
    end = col_cp
    while end < len(text) and (text[end] == "_" or ("a" + text[end]).isidentifier()):
        end += 1
    return text[col_cp:end]


def raw_name(text: str, col_cp: int, ident: str) -> tuple[str, bool]:
    """`ast` NFKC-normalises identifiers while source and tokens keep the raw spelling; return (raw spelling, differs)."""
    raw = ident_at(text, col_cp)
    if raw and unicodedata.normalize("NFKC", raw) == ident:
        return raw, raw != ident
    return ident, False


def _declared(node: ast.AST, kind: type[ast.Global] | type[ast.Nonlocal]) -> set[str]:
    """Names in `global`/`nonlocal` statements of this function body, without descending into nested scopes."""
    names: set[str] = set()
    stack: list[ast.AST] = list(getattr(node, "body", []))
    while stack:
        n = stack.pop()
        if isinstance(n, kind):
            names.update(n.names)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        stack.extend(ast.iter_child_nodes(n))
    return names


def _decorator_names(node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) -> list[str]:
    names: list[str] = []
    for d in node.decorator_list:
        target = d.func if isinstance(d, ast.Call) else d
        if isinstance(target, ast.Attribute):
            names.append(target.attr)
        elif isinstance(target, ast.Name):
            names.append(target.id)
    return names


_ABSTRACT_DECORATORS = {"overload", "abstractmethod", "abstractproperty", "abstractclassmethod", "abstractstaticmethod"}


def _is_stub_body(body: list[ast.stmt]) -> bool:
    """A body that is only a docstring and/or `...` (never executable code): an interface declaration."""
    return all(
        isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and (n.value.value is Ellipsis or isinstance(n.value.value, str))
        for n in body
    )


def _all_args(args: ast.arguments) -> list[ast.arg]:
    return [*args.posonlyargs, *args.args, *([args.vararg] if args.vararg else []), *args.kwonlyargs, *([args.kwarg] if args.kwarg else [])]


def _bodyless_function(node: ast.AST | None, owner: ast.AST | None) -> bool:
    """Parameters of this function bind nothing referenceable: an `@overload` signature, an abstract method, or a `Protocol`
    method whose body is only `...` (A6 item 5; the Python counterpart of the TypeScript `bodyless_parameter` flag). An abstract
    method that has a real body (reachable through `super()`) is still flagged: it is an interface declaration, and the flag only
    removes it from the pooled frame, where the drop is counted."""
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return False
    if _ABSTRACT_DECORATORS.intersection(_decorator_names(node)):
        return True
    if isinstance(owner, ast.ClassDef) and _is_stub_body(node.body):
        bases = [b.value if isinstance(b, ast.Subscript) else b for b in owner.bases]  # `Protocol[T]` is a Subscript
        return any((b.attr if isinstance(b, ast.Attribute) else getattr(b, "id", None)) == "Protocol" for b in bases)
    return False


_COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
_SCOPE_NODES = (ast.FunctionDef, ast.AsyncFunctionDef, *_COMPREHENSIONS)  # each opens its own Python 3 scope


class _Collector(ast.NodeVisitor):
    def __init__(self, file: str, lines: list[str]) -> None:
        self.file = file
        self.lines = lines
        self.decls: list[Decl] = []
        self.scopes: list[ast.AST] = []
        self.globals: list[set[str]] = []  # names declared `global` in each enclosing function
        self.nonlocals: list[set[str]] = []
        self.loop_targets: set[int] = set()  # ids of Name nodes that are `for` targets
        self.walrus_targets: set[int] = set()  # ids of `:=` target Name nodes (bind in the enclosing non-comprehension scope)

    def _scope(self, skip_comprehensions: bool = False) -> str | list[int]:
        for node in reversed(self.scopes):
            if skip_comprehensions and isinstance(node, _COMPREHENSIONS):
                continue
            if isinstance(node, _SCOPE_NODES):
                return [node.lineno, node.end_lineno or node.lineno]
        return "module"

    def _in_class(self) -> bool:
        return bool(self.scopes) and isinstance(self.scopes[-1], ast.ClassDef)

    def _binding(self, name: str, flags: set[str]) -> str | list[int] | None:
        """Flag names rebound under `global`/`nonlocal` in the directly enclosing function; return an overriding scope."""
        if self.globals and name in self.globals[-1]:
            flags.add("global_decl")  # binds the module-level name, so it is not local to the function
            return "module"
        if self.nonlocals and name in self.nonlocals[-1]:
            flags.add("nonlocal_decl")  # rebinds an enclosing function's name; scope left as this function
        return None

    def _add(self, name: str, kind: str, line: int, col_cp: int, flags: set[str], scope: str | list[int] | None = None) -> None:
        text = self.lines[line - 1] if 0 < line <= len(self.lines) else ""
        if _has_astral(text):
            flags.add("nonbmp_line")
        raw, differs = raw_name(text, col_cp, name)
        if differs:
            flags.add("nfkc_normalized")
        self.decls.append(
            {
                "sym_id": f"{self.file}:{line}:{col_cp}:{raw}",
                "name": raw,
                "kind": kind,
                "file": self.file,
                "line": line,
                "col_cp": col_cp,
                "scope": self._scope() if scope is None else scope,
                "flags": sorted(flags),
            }
        )

    def _def(self, node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef, kind: str) -> None:
        text = self.lines[node.lineno - 1]
        m = re.compile(r"\b(?:def|class)\s+").search(text, _cp(text, node.col_offset))
        name_col = m.end() if m is not None else -1
        if m is not None and unicodedata.normalize("NFKC", ident_at(text, name_col)) == node.name:
            decos = _decorator_names(node)
            flags = {"decorated"} if decos else set()
            if "overload" in decos:
                flags.add("overload")
            if isinstance(node, ast.ClassDef) and (node.bases or node.keywords):
                flags.add("has_bases")
            if node.name.startswith("_"):
                flags.add("private")
            scope = self._binding(node.name, flags)
            self._add(node.name, "method" if kind == "function" and self._in_class() else kind, node.lineno, name_col, flags, scope)
        is_function = isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        if is_function:
            self.globals.append(_declared(node, ast.Global))
            self.nonlocals.append(_declared(node, ast.Nonlocal))
        for decorator in node.decorator_list:
            self.visit(decorator)  # evaluated in the ENCLOSING scope, on lines before `node.lineno`
        self.scopes.append(node)
        for field, value in ast.iter_fields(node):
            if field == "decorator_list":
                continue
            for child in value if isinstance(value, list) else [value]:
                if isinstance(child, ast.AST):
                    self.visit(child)
        self.scopes.pop()
        if is_function:
            self.globals.pop()
            self.nonlocals.pop()

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._def(node, "function")

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._def(node, "function")

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self._def(node, "class")

    def _comprehension(self, node: ast.AST) -> None:
        self.scopes.append(node)
        self.generic_visit(node)
        self.scopes.pop()

    def visit_ListComp(self, node: ast.ListComp) -> None:
        self._comprehension(node)

    def visit_SetComp(self, node: ast.SetComp) -> None:
        self._comprehension(node)

    def visit_DictComp(self, node: ast.DictComp) -> None:
        self._comprehension(node)

    def visit_GeneratorExp(self, node: ast.GeneratorExp) -> None:
        self._comprehension(node)

    def visit_NamedExpr(self, node: ast.NamedExpr) -> None:
        self.walrus_targets.add(id(node.target))
        self.generic_visit(node)

    def _loop(self, node: ast.For | ast.AsyncFor) -> None:
        self.loop_targets.update(id(n) for n in ast.walk(node.target) if isinstance(n, ast.Name))
        self.generic_visit(node)

    def visit_For(self, node: ast.For) -> None:
        self._loop(node)

    def visit_AsyncFor(self, node: ast.AsyncFor) -> None:
        self._loop(node)

    def visit_arg(self, node: ast.arg) -> None:
        text = self.lines[node.lineno - 1]
        flags: set[str] = set()
        owner = self.scopes[-1] if self.scopes else None
        own_arg = isinstance(owner, (ast.FunctionDef, ast.AsyncFunctionDef)) and any(a is node for a in _all_args(owner.args))
        if own_arg and _bodyless_function(owner, self.scopes[-2] if len(self.scopes) > 1 else None):
            flags.add("bodyless_parameter")
        self._add(node.arg, "parameter", node.lineno, _cp(text, node.col_offset), flags)

    def visit_Name(self, node: ast.Name) -> None:
        if isinstance(node.ctx, ast.Store):
            text = self.lines[node.lineno - 1]
            kind = "attribute" if self._in_class() else "variable"
            flags: set[str] = set()
            if id(node) in self.loop_targets:
                flags.add("loop_target")  # throwaway binding: not a meaningful module-level name
            scope = self._binding(node.id, flags)
            if id(node) in self.walrus_targets:
                flags.add("walrus")  # may bind outside the span it is found in (defaults, decorators, annotations)
            if scope is None and id(node) in self.walrus_targets:
                scope = self._scope(skip_comprehensions=True)  # PEP 572: bound in the enclosing function, not the comprehension
            self._add(node.id, kind, node.lineno, _cp(text, node.col_offset), flags, scope)

    def _import(self, node: ast.Import | ast.ImportFrom) -> None:
        for alias in node.names:
            if alias.name == "*":
                continue
            text = self.lines[alias.lineno - 1]
            col = _cp(text, alias.col_offset)
            bound = alias.asname or alias.name.split(".")[0]
            if alias.asname:
                m = re.compile(r"\bas\s+(\w+)").search(text, col)
                col = m.start(1) if m else col
            flags = {"imported"}
            if alias.asname is not None and alias.asname == alias.name:
                flags.add("alias_same")  # `import x as x` / `from m import x as x`: the PEP 484 explicit re-export idiom
            if isinstance(node, ast.ImportFrom) and node.level > 0:
                flags.add("relative")
            if self._in_class():
                flags.add("class_body")  # becomes an attribute of the class, reachable from outside the enclosing function
            self._add(bound, "import", alias.lineno, col, flags, self._binding(bound, flags))

    def visit_Import(self, node: ast.Import) -> None:
        self._import(node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        self._import(node)


def py_imports(source: str, file: str) -> list[ImportRec]:
    """Every import binding of a file with its source module, for alias closure (`from m import x as h`, `import m.n as k`)."""
    lines = source.split("\n")
    out: list[ImportRec] = []
    for node in ast.walk(parse_quietly(source)):
        if not isinstance(node, (ast.Import, ast.ImportFrom)):
            continue
        for alias in node.names:
            text = lines[alias.lineno - 1]
            col = _cp(text, alias.col_offset)
            if alias.asname:
                m = re.compile(r"\bas\s+(\w+)").search(text, col)
                col = m.start(1) if m else col
            from_import = isinstance(node, ast.ImportFrom)
            out.append(
                {
                    "file": file,
                    "line": alias.lineno,
                    "col_cp": col,
                    "local": alias.asname or alias.name.split(".")[0],
                    "orig": alias.name if from_import else None,
                    "module": (node.module or "") if from_import else alias.name,
                    "level": node.level if from_import else 0,
                }
            )
    return sorted(out, key=lambda r: (r["line"], r["col_cp"]))


def py_decls(source: str, file: str) -> list[Decl]:
    tree = parse_quietly(source)
    collector = _Collector(file, source.split("\n"))
    collector.visit(tree)
    return collector.decls


def _string_constants(node: ast.AST) -> list[ast.Constant]:
    """String constants that are direct entries of a literal list/tuple, a `+` chain of them, or a single list/tuple."""
    if isinstance(node, (ast.List, ast.Tuple)):
        return [e for e in node.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return _string_constants(node.left) + _string_constants(node.right)
    return []


def _is_all(target: ast.AST) -> bool:
    return isinstance(target, ast.Name) and target.id == "__all__"


def _all_nodes(tree: ast.AST) -> list[ast.Constant]:
    """String entries of `__all__ = [..]`, `__all__: T = [..]`, `__all__ += [..]`, `[..] + [..]`, `.extend([..])`, `.append('x')`."""
    out: list[ast.Constant] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(_is_all(t) for t in node.targets):
            out += _string_constants(node.value)
        elif isinstance(node, (ast.AnnAssign, ast.AugAssign)) and _is_all(node.target) and node.value is not None:
            out += _string_constants(node.value)
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and _is_all(node.func.value)
            and node.func.attr in ("extend", "append")
            and len(node.args) == 1
        ):
            arg = node.args[0]
            if node.func.attr == "append" and isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                out.append(arg)
            elif node.func.attr == "extend":
                out += _string_constants(arg)
    return out


def _plain_entry(node: ast.Constant, lines: list[str]) -> tuple[int, int, str] | None:
    """(line, code point column of the content, name) for a single plain quoted string; None for prefixed, triple-quoted,
    escaped, multi-line or implicitly concatenated literals, which are skipped rather than guessed."""
    if node.end_lineno != node.lineno or node.end_col_offset is None:
        return None
    text = lines[node.lineno - 1]
    start = _cp(text, node.col_offset)
    end = _cp(text, node.end_col_offset)
    literal = text[start:end]
    value = node.value
    if not isinstance(value, str) or len(literal) < 2 or literal[0] not in "'\"" or literal[-1] != literal[0]:
        return None
    if literal[1:-1] != value or not value.isidentifier():
        return None
    return node.lineno, start + 1, value


def py_sites(source: str, file: str, tree: ast.AST | None = None) -> list[Site]:
    """NAME tokens (identifiers, attribute names, keyword-argument names) plus `__all__` string entries, with raw-line `nth`."""
    lines = source.split("\n")
    indexes: dict[int, dict[str, list[int]]] = {}
    sites: list[Site] = []
    prev: tokenize.TokenInfo | None = None

    def nth(row: int, token: str, col: int) -> int:
        text = lines[row - 1]
        if row not in indexes:
            indexes[row] = line_index(text)
        return nth_in_index(indexes[row], text, token, col)

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)  # 3.12's tokenizer reports invalid escapes inside f-strings
        for tok in tokenize.generate_tokens(io.StringIO(source).readline):
            if tok.type == tokenize.NAME and not keyword.iskeyword(tok.string):
                row, col = tok.start
                kind = "attr" if prev is not None and prev.string == "." else "ident"
                sites.append(
                    {"file": file, "line": row, "col_cp": col, "nth": nth(row, tok.string, col), "token": tok.string, "kind": kind}
                )
            if tok.type not in (tokenize.NL, tokenize.COMMENT):
                prev = tok
    parsed = tree if tree is not None else parse_quietly(source)
    kwarg_at = {
        (n.lineno, _cp(lines[n.lineno - 1], n.col_offset))
        for n in ast.walk(parsed)
        if isinstance(n, ast.keyword) and n.arg is not None and 0 < n.lineno <= len(lines)
    }
    for site in sites:
        if site["kind"] == "ident" and (site["line"], site["col_cp"]) in kwarg_at:
            site["kind"] = "kwarg"  # `f(name=...)`: names a parameter of the callee from outside the callee
    for node in _all_nodes(parsed):
        entry = _plain_entry(node, lines)
        if entry is not None:
            row, col, name = entry
            sites.append({"file": file, "line": row, "col_cp": col, "nth": nth(row, name, col), "token": name, "kind": "all_entry"})
    return sorted(sites, key=lambda s: (s["line"], s["col_cp"]))


def py_facts(root: Path, files: list[str]) -> RepoFacts:
    """Facts for `files` (relative POSIX paths) under `root`; files that fail to decode or parse are listed, not dropped.

    `python` records the interpreter version, because what parses depends on it (for example 3.13 syntax on 3.12)."""
    decls: list[Decl] = []
    sites: list[Site] = []
    unparsed: list[str] = []
    for rel in files:
        try:
            source = (root / rel).read_text(encoding="utf-8")
            tree = parse_quietly(source)
            collector = _Collector(rel, source.split("\n"))
            collector.visit(tree)
            file_sites = py_sites(source, rel, tree)
        except (UnicodeDecodeError, SyntaxError, ValueError, OverflowError, tokenize.TokenError, RecursionError, MemoryError):
            unparsed.append(rel)
            continue
        decls += collector.decls
        sites += file_sites
    return {"python": sys.version.split()[0], "decls": decls, "sites": sites, "unparsed": sorted(unparsed)}


def summarize(facts: RepoFacts) -> dict[str, Any]:
    by_kind: dict[str, int] = {}
    for d in facts["decls"]:
        by_kind[d["kind"]] = by_kind.get(d["kind"], 0) + 1
    return {
        "python": facts["python"],
        "decls": len(facts["decls"]),
        "sites": len(facts["sites"]),
        "unparsed": len(facts["unparsed"]),
        "by_kind": by_kind,
    }
