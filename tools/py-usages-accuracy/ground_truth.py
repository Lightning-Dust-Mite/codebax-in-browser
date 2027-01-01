"""Independent ground truth for the RefWing Python accuracy measurement (CIB-45).

Run with an ISOLATED interpreter that has only jedi installed:  <venv>/bin/python -I ground_truth.py --root SNAPSHOT --out FILE.json

It never imports pyright or any RefWing code. Two oracles resolve every identifier occurrence of every .py file of the snapshot:
  1. Jedi (`Script.goto(..., follow_imports=True)`), a type-inference engine.
  2. A small scope-aware resolver built only on `ast` (LEGB scoping, imports resolved inside the snapshot, `self.x`, `Class.x`,
     `module.x`). It abstains on anything that needs type inference (`obj.method()` where obj is a local value).
Each occurrence gets a label: agreed (both name the same symbol), single (only Jedi resolved it), ambiguous (they disagree, or only the
AST resolved it), external (both say outside the snapshot), unresolved (neither resolves it).

A SYMBOL is a declaration group: every binding site of one name in one scope (module, class, function), plus `self.name = ...`
assignments in the methods of a class. Jedi returns the reaching assignment and Pyright the first declaration, so positions alone would
split one variable in two; the group's canonical position is its first binding site.

Positions follow the extension: 1-based line, 0-based UTF-16 code-unit column. Limits are stated in the README next to the report.
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import sys

import jedi
import parso

NEWLINE = re.compile(r"\r\n|\r|\n")
MAX_IMPORT_DEPTH = 8
MAX_BASE_DEPTH = 6


def utf16_col(line: str, chars: int) -> int:
    """UTF-16 code units before character index `chars` of `line` (an astral character counts 2)."""
    return chars + sum(1 for c in line[:chars] if ord(c) > 0xFFFF)


def chars_from_utf16(line: str, units: int) -> int:
    n = 0
    for i, c in enumerate(line):
        if n >= units:
            return i
        n += 2 if ord(c) > 0xFFFF else 1
    return len(line)


class Source:
    def __init__(self, path: str, text: str) -> None:
        self.path = path
        self.text = text
        self.lines = NEWLINE.split(text)

    def char_col(self, lineno: int, byte_off: int) -> int:
        line = self.lines[lineno - 1]
        return len(line.encode("utf-8")[:byte_off].decode("utf-8", "ignore"))

    def pos(self, lineno: int, char_col: int) -> tuple[int, int]:
        return lineno, utf16_col(self.lines[lineno - 1], char_col)


class Scope:
    def __init__(self, kind: str, name: str, parent: Scope | None, node: ast.AST | None, src: Source) -> None:
        self.kind = kind  # module | class | function | comp
        self.name = name
        self.parent = parent
        self.node = node
        self.src = src
        self.bindings: dict[str, list[dict]] = {}
        self.globals: set[str] = set()
        self.nonlocals: set[str] = set()
        self.first_param: str | None = None
        self.qual = ""

    def add(self, name: str, site: dict) -> None:
        self.bindings.setdefault(name, []).append(site)


class Module:
    def __init__(self, src: Source, tree: ast.Module) -> None:
        self.src = src
        self.tree = tree
        self.scope = Scope("module", "", None, tree, src)
        self.scopes: list[Scope] = [self.scope]
        self.lookups: list[dict] = []  # occurrences to resolve after all bindings are known
        self.occurrences: list[dict] = []


def name_tokens(src: Source, node: ast.AST) -> list[tuple[str, int, int]]:
    """(text, lineno, char_col) of identifiers the node introduces by name, for nodes whose `name` field has no own position."""
    out: list[tuple[str, int, int]] = []
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        line = src.lines[node.lineno - 1]
        start = src.char_col(node.lineno, node.col_offset)
        m = re.compile(r"\b(?:def|class)\s+(" + re.escape(node.name) + r")\b").search(line, start)
        if m:
            out.append((node.name, node.lineno, m.start(1)))
    return out


class Builder(ast.NodeVisitor):
    """Pass 1: scopes, binding sites, occurrence records. Name lookups are queued for pass 2."""

    def __init__(self, mod: Module) -> None:
        self.mod = mod
        self.src = mod.src
        self.scope = mod.scope

    # ---- recording helpers
    def occ(self, name: str, lineno: int, char_col: int, role: str, node: ast.AST, **extra) -> dict:
        line, start = self.src.pos(lineno, char_col)
        rec = {
            "name": name,
            "line": line,
            "start": start,
            "end": start + sum(2 if ord(c) > 0xFFFF else 1 for c in name),
            "role": role,
            "scope": self.scope,
            "node": node,
            **extra,
        }
        self.mod.occurrences.append(rec)
        return rec

    def bind(self, name: str, rec: dict, kind: str, **extra) -> None:
        scope = self.scope
        if name in scope.globals:
            scope = self.mod.scope
        elif name in scope.nonlocals:
            s = scope.parent
            while s is not None and not (s.kind == "function" and name in s.bindings):
                s = s.parent
            scope = s or scope
        scope.add(name, {"rec": rec, "kind": kind, **extra})
        rec["binding_scope"] = scope
        rec["binding_kind"] = kind

    def push(self, kind: str, name: str, node: ast.AST) -> Scope:
        s = Scope(kind, name, self.scope, node, self.src)
        self.mod.scopes.append(s)
        self.scope = s
        return s

    def pop(self) -> None:
        assert self.scope.parent is not None
        self.scope = self.scope.parent

    # ---- definitions
    def visit_FunctionDef(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        for d in node.decorator_list:
            self.visit(d)
        for default in [*node.args.defaults, *[d for d in node.args.kw_defaults if d is not None]]:
            self.visit(default)
        for a in [*node.args.posonlyargs, *node.args.args, node.args.vararg, *node.args.kwonlyargs, node.args.kwarg]:
            if a is not None and a.annotation is not None:
                self.visit(a.annotation)
        if node.returns is not None:
            self.visit(node.returns)
        for text, ln, col in name_tokens(self.src, node):
            rec = self.occ(text, ln, col, "decl", node)
            self.bind(node.name, rec, "method" if self.scope.kind == "class" else "function", node=node)
        fscope = self.push("function", node.name, node)
        params = [*node.args.posonlyargs, *node.args.args]
        if params:
            fscope.first_param = params[0].arg
        for a in [*params, node.args.vararg, *node.args.kwonlyargs, node.args.kwarg]:
            if a is None:
                continue
            rec = self.occ(a.arg, a.lineno, self.src.char_col(a.lineno, a.col_offset), "decl", a)
            fscope.add(a.arg, {"rec": rec, "kind": "param", "node": a})
            rec["binding_scope"], rec["binding_kind"] = fscope, "param"
        for stmt in node.body:
            self.visit(stmt)
        self.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Lambda(self, node: ast.Lambda) -> None:
        for default in [*node.args.defaults, *[d for d in node.args.kw_defaults if d is not None]]:
            self.visit(default)
        fscope = self.push("function", "<lambda>", node)
        for a in [*node.args.posonlyargs, *node.args.args, node.args.vararg, *node.args.kwonlyargs, node.args.kwarg]:
            if a is None:
                continue
            rec = self.occ(a.arg, a.lineno, self.src.char_col(a.lineno, a.col_offset), "decl", a)
            fscope.add(a.arg, {"rec": rec, "kind": "param", "node": a})
            rec["binding_scope"], rec["binding_kind"] = fscope, "param"
        self.visit(node.body)
        self.pop()

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        for d in node.decorator_list:
            self.visit(d)
        for b in node.bases:
            self.visit(b)
        for k in node.keywords:
            self.visit(k.value)
        for text, ln, col in name_tokens(self.src, node):
            rec = self.occ(text, ln, col, "decl", node)
            self.bind(node.name, rec, "class", node=node)
        cscope = self.push("class", node.name, node)
        cscope.bases = node.bases  # type: ignore[attr-defined]
        for stmt in node.body:
            self.visit(stmt)
        self.pop()

    def _comp(self, node: ast.AST, elts: list[ast.AST]) -> None:
        self.push("comp", "<comp>", node)
        for gen in node.generators:  # type: ignore[attr-defined]
            self.visit(gen.iter)
            self.visit(gen.target)
            for cond in gen.ifs:
                self.visit(cond)
        for e in elts:
            self.visit(e)
        self.pop()

    def visit_ListComp(self, node: ast.ListComp) -> None:
        self._comp(node, [node.elt])

    visit_SetComp = visit_GeneratorExp = visit_ListComp

    def visit_DictComp(self, node: ast.DictComp) -> None:
        self._comp(node, [node.key, node.value])

    def visit_Assign(self, node: ast.Assign) -> None:
        self.generic_visit(node)
        # `__slots__ = ("a", "b")` declares the attributes a and b (Python semantics, and what Pyright reports as their first declaration)
        if self.scope.kind == "class" and any(isinstance(t, ast.Name) and t.id == "__slots__" for t in node.targets):
            v = node.value
            for e in v.elts if isinstance(v, (ast.Tuple, ast.List)) else [v]:
                if isinstance(e, ast.Constant) and isinstance(e.value, str) and e.lineno == e.end_lineno:
                    col = self.src.char_col(e.lineno, e.col_offset)  # Pyright reports the literal, quote included
                    if self.src.lines[e.lineno - 1][col + 1 : col + 1 + len(e.value)] == e.value:
                        line, start = self.src.pos(e.lineno, col)
                        self.scope.add(e.value, {"rec": {"line": line, "start": start}, "kind": "attribute", "node": e})

    # ---- imports
    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            self._alias(node, alias, None)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        # the module path tokens (`from a.b import`) are module references, recorded as role "import-module"
        if node.module:
            line = self.src.lines[node.lineno - 1]
            m = re.compile(r"\bfrom\s+(\.*)\s*(" + re.escape(node.module).replace(r"\.", r"\s*\.\s*") + r")").search(line)
            if m:
                col = m.start(2)
                for part in node.module.split("."):
                    j = line.find(part, col)
                    self.occ(part, node.lineno, j, "import-module", node, module_parts=(node.module, part), level=node.level)
                    col = j + len(part)
        for alias in node.names:
            self._alias(node, alias, node)

    def _alias(self, stmt: ast.AST, alias: ast.alias, frm: ast.ImportFrom | None) -> None:
        lineno = alias.lineno
        line = self.src.lines[lineno - 1]
        col = self.src.char_col(lineno, alias.col_offset)
        if alias.name == "*":
            return
        parts = alias.name.split(".")
        cur = col
        recs = []
        for part in parts:
            j = line.find(part, cur)
            if j < 0:
                return
            recs.append((part, j))
            cur = j + len(part)
        if frm is not None:  # from X import name [as asname]
            rec = self.occ(alias.name, lineno, recs[0][1], "import", stmt, alias=alias, frm=frm)
            asrec = None
            if alias.asname:
                j = line.find(alias.asname, cur)
                asrec = self.occ(alias.asname, lineno, j, "import-as", stmt, alias=alias, frm=frm)
            bound = alias.asname or alias.name
            target_rec = asrec or rec
            self.bind(bound, target_rec, "import", alias=alias, frm=frm)
            rec["binding_scope"] = self.scope
        else:  # import a.b.c [as d]
            first = None
            for i, (part, j) in enumerate(recs):
                r = self.occ(part, lineno, j, "import-module", stmt, module_parts=(alias.name, part), dotted_index=i, level=0)
                first = first or r
            if alias.asname:
                j = line.find(alias.asname, cur)
                asrec = self.occ(alias.asname, lineno, j, "import-as", stmt, alias=alias, frm=None)
                self.bind(alias.asname, asrec, "import", alias=alias, frm=None, whole=True)
            else:
                assert first is not None
                self.bind(parts[0], first, "import", alias=alias, frm=None, whole=False)

    # ---- statements and names
    def visit_Global(self, node: ast.Global) -> None:
        self.scope.globals.update(node.names)

    def visit_Nonlocal(self, node: ast.Nonlocal) -> None:
        self.scope.nonlocals.update(node.names)

    def visit_ExceptHandler(self, node: ast.ExceptHandler) -> None:
        if node.type is not None:
            self.visit(node.type)
        if node.name:
            line = self.src.lines[node.lineno - 1]
            m = re.search(r"\bas\s+(" + re.escape(node.name) + r")\b", line[self.src.char_col(node.lineno, node.col_offset) :])
            if m:
                base = self.src.char_col(node.lineno, node.col_offset)
                rec = self.occ(node.name, node.lineno, base + m.start(1), "decl", node)
                self.bind(node.name, rec, "local", node=node)
        for stmt in node.body:
            self.visit(stmt)

    def visit_Name(self, node: ast.Name) -> None:
        col = self.src.char_col(node.lineno, node.col_offset)
        if isinstance(node.ctx, ast.Store):
            rec = self.occ(node.id, node.lineno, col, "decl", node)
            kind = "variable" if self.scope.kind == "module" else "local"
            if self.scope.kind == "class":
                kind = "attribute"
            if node.id in self.scope.globals:
                kind = "variable"
            self.bind(node.id, rec, kind, node=node)
        else:
            rec = self.occ(node.id, node.lineno, col, "use", node)
            self.mod.lookups.append(rec)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        self.visit(node.value)
        lineno = node.end_lineno or node.lineno
        col = self.src.char_col(lineno, (node.end_col_offset or 0)) - len(node.attr)
        if self.src.lines[lineno - 1][col : col + len(node.attr)] != node.attr:
            return  # the attribute name is not where the AST says (line continuation inside the expression): not enumerated
        if isinstance(node.ctx, ast.Store) and isinstance(node.value, ast.Name):
            owner = self._self_class(node.value.id)
            if owner is not None:
                rec = self.occ(node.attr, lineno, col, "decl", node, attr_of=node.value)
                owner.add(node.attr, {"rec": rec, "kind": "attribute", "node": node})
                rec["binding_scope"], rec["binding_kind"] = owner, "attribute"
                return
        rec = self.occ(node.attr, lineno, col, "use", node, attr_of=node.value)
        self.mod.lookups.append(rec)

    def _self_class(self, name: str) -> Scope | None:
        s = self.scope
        while s is not None and s.kind == "comp":
            s = s.parent
        if s is not None and s.kind == "function" and s.first_param == name and s.parent is not None and s.parent.kind == "class":
            return s.parent
        return None

    def visit_keyword(self, node: ast.keyword) -> None:
        if node.arg is not None:
            self.occ(node.arg, node.lineno, self.src.char_col(node.lineno, node.col_offset), "keyword", node)
        self.visit(node.value)

    def visit_NamedExpr(self, node: ast.NamedExpr) -> None:
        self.visit(node.value)
        target = node.target
        col = self.src.char_col(target.lineno, target.col_offset)
        rec = self.occ(target.id, target.lineno, col, "decl", target)
        saved = self.scope
        while self.scope.kind == "comp" and self.scope.parent is not None:
            self.scope = self.scope.parent
        self.bind(target.id, rec, "variable" if self.scope.kind == "module" else "local", node=target)
        self.scope = saved


# ------------------------------------------------------------------------------------------------------------------ pass 2

class World:
    def __init__(self, root: str, files: dict[str, Source]) -> None:
        self.root = root
        self.mods: dict[str, Module] = {}
        for path, src in files.items():
            try:
                tree = ast.parse(src.text, filename=path)
            except SyntaxError:
                continue
            m = Module(src, tree)
            Builder(m).visit(tree)
            self.mods[path] = m
        self.roots = [""] + (["src/"] if any(p.startswith("src/") for p in self.mods) else [])
        self._name_scopes()

    def _name_scopes(self) -> None:
        used: dict[tuple[str, str], int] = {}
        for path, m in self.mods.items():
            for s in m.scopes:
                parts = []
                p: Scope | None = s
                while p is not None and p.kind != "module":
                    parts.append(p.name)
                    p = p.parent
                qual = ".".join(reversed(parts))
                key = (path, qual)
                used[key] = used.get(key, 0) + 1
                s.qual = qual if used[key] == 1 else f"{qual}@{getattr(s.node, 'lineno', 0)}"

    # group ids -------------------------------------------------------------------------------------------------------
    def gid(self, scope: Scope, name: str) -> str:
        return f"{scope.src.path}#{scope.qual + '.' if scope.qual else ''}{name}"

    def module_file(self, dotted: str, level: int, origin: str) -> str | None:
        if level:
            base = origin.rsplit("/", 1)[0] if "/" in origin else ""
            for _ in range(level - 1):
                base = base.rsplit("/", 1)[0] if "/" in base else ""
            bases = [base]
            rel = dotted.replace(".", "/") if dotted else ""
        else:
            bases = [r.rstrip("/") for r in self.roots]
            rel = dotted.replace(".", "/")
        for b in bases:
            stem = "/".join(x for x in (b, rel) if x)
            for cand in (f"{stem}/__init__.py" if stem else "__init__.py", f"{stem}.py"):
                if cand in self.mods:
                    return cand
        return None

    # resolution ------------------------------------------------------------------------------------------------------
    def lookup_scope(self, scope: Scope, name: str) -> Scope | None:
        s: Scope | None = scope
        first = True
        if name in scope.globals:
            return self._module_scope(scope)
        while s is not None:
            if s.kind != "class" or first:
                if name in s.bindings:
                    return s
                if name in s.nonlocals:
                    pass
            first = False
            s = s.parent
        return None

    def _module_scope(self, scope: Scope) -> Scope:
        s = scope
        while s.parent is not None:
            s = s.parent
        return s

    def resolve_group(self, scope: Scope, name: str, depth: int = 0):
        """A binding of `name` visible from `scope` -> ('sym', group_id, kind, site) | ('module', file) | ('ext',) | None."""
        owner = self.lookup_scope(scope, name)
        if owner is None:
            return ("ext",)  # builtin or undefined global
        return self.resolve_binding(owner, name, depth)

    def resolve_binding(self, owner: Scope, name: str, depth: int = 0):
        sites = owner.bindings[name]
        first = sites[0]
        if first["kind"] == "import":
            if depth > MAX_IMPORT_DEPTH:
                return None
            # every import binding of the name must agree (try/except ImportError fallbacks bind one name twice): else abstain
            results = [self.follow_import(s, owner.src.path, depth + 1) for s in sites if s["kind"] == "import"]
            return results[0] if all(r == results[0] for r in results) and len(results) == len(sites) else None
        kind = next((s["kind"] for s in sites if s["kind"] in ("function", "method", "class")), first["kind"])
        if owner.kind == "class" and kind in ("local", "variable"):
            kind = "attribute"
        return ("sym", self.gid(owner, name), kind, owner)

    def follow_import(self, site: dict, origin: str, depth: int):
        alias, frm = site["alias"], site["frm"]
        if frm is not None:
            tmod = self.module_file(frm.module or "", frm.level, origin)
            if tmod is None:
                return ("ext",)
            mod = self.mods[tmod]
            name = alias.name
            if name in mod.scope.bindings:
                return self.resolve_binding(mod.scope, name, depth)
            sub = self.module_file(((frm.module + ".") if frm.module else "") + name, frm.level, origin)
            if sub is not None:
                return ("module", sub)
            return ("ext",) if frm.level == 0 else None
        whole = site.get("whole")
        dotted = alias.name if whole else alias.name.split(".")[0]
        f = self.module_file(dotted, 0, origin)
        return ("module", f) if f else ("ext",)

    def class_attr(self, cls_scope: Scope, attr: str, depth: int = 0):
        if attr in cls_scope.bindings:
            return self.resolve_binding(cls_scope, attr, 0)
        if depth >= MAX_BASE_DEPTH:
            return None
        for base in getattr(cls_scope, "bases", []):
            target = self.resolve_expr(base, cls_scope.parent or cls_scope)
            if target and target[0] == "sym" and target[2] == "class":
                bscope = self.class_scope_of(target)
                if bscope is not None:
                    got = self.class_attr(bscope, attr, depth + 1)
                    if got is not None:
                        return got
        return None

    def class_scope_of(self, sym) -> Scope | None:
        owner: Scope = sym[3]
        name = sym[1].split("#", 1)[1].rsplit(".", 1)[-1]
        site = owner.bindings[name][0]
        node = site.get("node")
        for s in self.mods[owner.src.path].scopes:
            if s.node is node and s.kind == "class":
                return s
        return None

    def resolve_expr(self, expr: ast.AST, scope: Scope):
        if isinstance(expr, ast.Name):
            return self.resolve_group(scope, expr.id)
        if isinstance(expr, ast.Attribute):
            base = self.resolve_expr(expr.value, scope)
            return self.attr_of(base, expr.attr, scope, expr.value)
        return None

    def attr_of(self, base, attr: str, scope: Scope, value_expr: ast.AST):
        if isinstance(value_expr, ast.Name):
            s = scope
            while s is not None and s.kind == "comp":
                s = s.parent
            if s is not None and s.kind == "function" and s.first_param == value_expr.id and s.parent and s.parent.kind == "class":
                return self.class_attr(s.parent, attr)
        if base is None:
            return None
        if base[0] == "module":
            mod = self.mods[base[1]]
            if attr in mod.scope.bindings:
                return self.resolve_binding(mod.scope, attr, 0)
            pkg = base[1][: -len("/__init__.py")] if base[1].endswith("__init__.py") else None
            if pkg is not None:
                for cand in (f"{pkg}/{attr}/__init__.py", f"{pkg}/{attr}.py"):
                    if cand in self.mods:
                        return ("module", cand)
            return None
        if base[0] == "sym" and base[2] == "class":
            cs = self.class_scope_of(base)
            if cs is not None:
                return self.class_attr(cs, attr)
        return None

    def ast_resolve(self, mod: Module, rec: dict):
        """('sym', gid, kind, scope) | ('module', file) | ('ext',) | None (abstain)."""
        role = rec["role"]
        scope: Scope = rec["scope"]
        if role == "decl" or role == "import-as":
            bs = rec.get("binding_scope")
            if role == "import-as" or rec.get("binding_kind") == "import":
                return self.follow_import({"alias": rec["alias"], "frm": rec["frm"], "whole": True}, mod.src.path, 0)
            if bs is None:
                return None
            return self.resolve_binding(bs, rec["name"], 0)
        if role == "import":
            return self.follow_import({"alias": rec["alias"], "frm": rec["frm"]}, mod.src.path, 0)
        if role == "import-module":
            dotted, part = rec["module_parts"]
            level = rec.get("level", 0)
            parts = dotted.split(".")
            idx = rec.get("dotted_index")
            if idx is None:
                idx = parts.index(part)
            f = self.module_file(".".join(parts[: idx + 1]), level, mod.src.path)
            return ("module", f) if f else ("ext",)
        if role == "keyword":
            return None
        node = rec["node"]
        if "attr_of" in rec:
            base = self.resolve_expr(rec["attr_of"], scope)
            return self.attr_of(base, rec["name"], scope, rec["attr_of"])
        if isinstance(node, ast.Name):
            return self.resolve_group(scope, node.id)
        return None

    def group_sites(self, gscope: Scope, name: str) -> list[dict]:
        return gscope.bindings.get(name, [])


# ------------------------------------------------------------------------------------------------------------------ driver

def jedi_targets(script: jedi.Script, rec: dict, src: Source, root: str):
    line_text = src.lines[rec["line"] - 1]
    col = chars_from_utf16(line_text, rec["start"])
    try:
        names = script.goto(rec["line"], col, follow_imports=True, follow_builtin_imports=False)
    except Exception as e:  # Jedi raises on some constructs; that is data, not a crash
        return ("error", type(e).__name__)
    if not names:
        return ("none", None)
    out = []
    for n in names:
        mp = n.module_path
        if mp is None:
            out.append(("ext", None))
            continue
        p = str(mp)
        if not p.startswith(root + os.sep) or not p.endswith(".py"):
            out.append(("ext", None))
            continue
        out.append(("in", (p[len(root) + 1 :], n.line, n.column, n.type)))
    return ("ok", out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    root = os.path.realpath(args.root)
    files: dict[str, Source] = {}
    for dp, dn, fn in os.walk(root):
        dn[:] = sorted(d for d in dn if d != ".git")
        for f in sorted(fn):
            if f.endswith(".py"):
                p = os.path.relpath(os.path.join(dp, f), root).replace(os.sep, "/")
                with open(os.path.join(root, p), encoding="utf-8", newline="") as fh:
                    files[p] = Source(p, fh.read())
    world = World(root, files)
    sys_path = [root] + ([os.path.join(root, "src")] if os.path.isdir(os.path.join(root, "src")) else [])
    project = jedi.Project(path=root, added_sys_path=sys_path, smart_sys_path=False)

    symbols: dict[str, dict] = {}
    occs: list[dict] = []
    stats = {"jedi_errors": 0, "files": len(files), "files_unparsed": len(files) - len(world.mods)}

    def sym_from_scope(gid: str, kind: str, gscope: Scope) -> str:
        if gid in symbols:
            return gid
        name = gid.split("#", 1)[1].rsplit(".", 1)[-1]
        sites = world.group_sites(gscope, name)
        recs = sorted((s["rec"] for s in sites), key=lambda r: (r["line"], r["start"]))
        first = recs[0]
        symbols[gid] = {
            "name": name,
            "kind": kind,
            "path": gscope.src.path,
            "line": first["line"],
            "start": first["start"],
            "sites": [[r["line"], r["start"]] for r in recs],
        }
        return gid

    # binding token position -> group, across the snapshot (used to map Jedi targets, which are positions, onto groups)
    pos_to_group: dict[tuple[str, int, int], tuple[str, str, Scope]] = {}
    for path, m in world.mods.items():
        for s in m.scopes:
            for name, sites in s.bindings.items():
                for site in sites:
                    if site["kind"] == "import":
                        continue
                    r = site["rec"]
                    res = world.resolve_binding(s, name, 0)
                    if res and res[0] == "sym":
                        pos_to_group[(path, r["line"], r["start"])] = (res[1], res[2], s)

    occ_index = {(pth, r["line"], r["start"]): (mm, r) for pth, mm in world.mods.items() for r in mm.occurrences}

    for path in sorted(world.mods):
        m = world.mods[path]
        src = m.src
        script = jedi.Script(code=src.text, path=os.path.join(root, path), project=project)
        for rec in sorted(m.occurrences, key=lambda r: (r["line"], r["start"])):
            ar = world.ast_resolve(m, rec)
            jt = jedi_targets(script, rec, src, root)
            # --- Jedi side -> set of group ids / module targets
            jgroups: set[str] = set()
            jmod: set[str] = set()
            jext = False
            jnone = False
            if jt[0] == "error":
                stats["jedi_errors"] += 1
                jnone = True
            elif jt[0] == "none":
                jnone = True
            else:
                for kind, t in jt[1]:
                    if kind == "ext":
                        jext = True
                        continue
                    tpath, tline, tcol, ttype = t
                    if tline is None:  # a module target carries no position
                        if ttype == "module":
                            jmod.add(tpath)
                        else:
                            jext = True
                        continue
                    tsrc = files[tpath]
                    tstart = utf16_col(tsrc.lines[tline - 1], tcol) if tline - 1 < len(tsrc.lines) else tcol
                    if ttype == "module":
                        jmod.add(tpath)
                        continue
                    g = pos_to_group.get((tpath, tline, tstart))
                    if g is None:
                        # Jedi points at a token that is not a plain binding (a `del x`, an augmented assignment, ...): resolve the name
                        # at that position from its own scope with the AST resolver, so one variable stays one symbol
                        hit = occ_index.get((tpath, tline, tstart))
                        r2 = world.ast_resolve(hit[0], hit[1]) if hit else None
                        if r2 is not None and r2[0] == "sym":
                            g = (r2[1], r2[2], r2[3])
                    if g is not None:
                        jgroups.add(sym_from_scope(g[0], g[1], g[2]))
                    else:
                        gid = f"{tpath}#@{tline}:{tstart}"
                        if gid not in symbols:
                            symbols[gid] = {
                                "name": "?",
                                "kind": f"jedi-{ttype}",
                                "path": tpath,
                                "line": tline,
                                "start": tstart,
                                "sites": [[tline, tstart]],
                            }
                        jgroups.add(gid)
            # --- AST side
            agroup: str | None = None
            amod: str | None = None
            aext = False
            if ar is not None:
                if ar[0] == "sym":
                    agroup = sym_from_scope(ar[1], ar[2], ar[3])
                elif ar[0] == "module":
                    amod = ar[1]
                else:
                    aext = True
            # --- label
            label, gid, modtarget = "unresolved", None, None
            if rec["role"] == "decl" and agroup is not None:
                # a binding site names its own symbol syntactically; Jedi's goto on a def name may return the overridden parent instead
                label, gid = "agreed", agroup
            elif agroup is not None or amod is not None:
                if jgroups or jmod:
                    if (agroup is not None and agroup in jgroups) or (amod is not None and amod in jmod):
                        label, gid, modtarget = "agreed", agroup, amod
                    else:
                        label = "ambiguous"
                elif jext or jnone:
                    label = "ambiguous"
            elif aext:
                label = "external" if (jext or jnone or not (jgroups or jmod)) and not (jgroups or jmod) else "ambiguous"
            else:  # AST abstains
                if len(jgroups) == 1 and not jmod:
                    label, gid = "single", next(iter(jgroups))
                elif len(jmod) == 1 and not jgroups:
                    label, modtarget = "single", next(iter(jmod))
                elif jgroups or jmod:
                    label = "ambiguous"
                elif jext:
                    label = "external"
            occs.append(
                {
                    "path": path,
                    "line": rec["line"],
                    "start": rec["start"],
                    "end": rec["end"],
                    "name": rec["name"],
                    "role": rec["role"],
                    "label": label,
                    "symbol": gid,
                    "module": modtarget,
                    "jedi": "|".join(sorted(jgroups | jmod)) if (jgroups or jmod) else ("external" if jext else "none"),
                    "ast": agroup or amod or ("external" if aext else "abstain"),
                }
            )
    out = {
        "tool": {
            "python": sys.version.split()[0],
            "jedi": jedi.__version__,
            "parso": parso.__version__,
        },
        "stats": stats,
        "symbols": symbols,
        "occurrences": occs,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, separators=(",", ":"), sort_keys=True)
    print(json.dumps({"occurrences": len(occs), "symbols": len(symbols), **stats}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
