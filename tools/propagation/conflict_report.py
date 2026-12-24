"""Textual merge-conflict report for a sync, with no model call (CIB-158, DESIGN-NOTE section 12 item 6; offline, read-only).

`report` runs only read-only git commands (`rev-parse`, `merge-base`, `ls-tree`, and `merge-tree <base> <target> <source>` in its legacy
three-argument form, which prints the merge result and writes nothing). The legacy form is deprecated and does NOT model renames or
directory/file conflicts, so CLEAN is only ever PROVEN, never inferred from the absence of a marker:

- CLEAN: every section of the output is positively classified as clean (one-sided add, removal of an unchanged file, identical add on both
  sides, a text change on both sides with a merged hunk, equal modes), stderr is empty and no file/directory structural conflict exists.
  Even then it means textually clean only: semantic breakage is visible only to CI on the merged head.
- CONFLICT: content markers, or delete versus modify.
- PROVISIONAL: anything the parser cannot prove clean (binary or mode-only changes, unrecognised or misplaced output, stderr warnings,
  directory/file clashes). It is held exactly like a conflict, but says it is unproven rather than conflicted.

Forbidden paths (`claude_adapter.forbidden`: workflows, scripts, lock files, policy files, the ledger) are listed separately and are never
auto-resolved. With no API (the shipped default) `plan_no_api` turns CONFLICT and PROVISIONAL into `sync:needs-human`; it never applies a
patch, writes a ref, labels or comments. Standard library only; no network.
"""

from __future__ import annotations

import re
import subprocess
from collections.abc import Callable
from typing import NamedTuple

import claude_adapter as ca

SHA40 = re.compile(r"[0-9a-f]{40}")
ALLOWED = ("rev-parse", "merge-base", "merge-tree", "ls-tree")
HOLD_NEEDS_HUMAN = "sync:needs-human"
CLEAN, CONFLICT, PROVISIONAL = "CLEAN", "CONFLICT", "PROVISIONAL"
_HEADER = re.compile(r"^(merged|added in (?:local|remote|both)|removed in (?:local|remote)|changed in both)$")
_MARKER = re.compile(r"^\+<+ \.our\r?$")  # the label line ends with the file's own EOL, so CRLF files keep a \r
_ENTRY = re.compile(r"^  (base|our|their|result)\s+(\d+) ([0-9a-f]{40}) (.+)$")


class Report(NamedTuple):
    status: str
    files: tuple[str, ...]  # every conflicted path, sorted
    forbidden: tuple[str, ...]  # the subset a model may never touch
    reason: str


class Decision(NamedTuple):
    status: str  # "CLEAN" | "NEEDS_HUMAN"
    hold: str | None
    reasons: tuple[str, ...]


class _Git:
    """Three read-only commands; anything else is refused before a process starts."""

    def __init__(self, repo: str, runner: Callable[..., subprocess.CompletedProcess] | None = None):
        self.repo = repo
        self._run = runner or subprocess.run

    def run(self, *args: str) -> subprocess.CompletedProcess:
        if not args or args[0] not in ALLOWED:
            raise PermissionError(f"git {args[:1]} is not a read-only command of this module")
        return self._run(["git", "-C", self.repo, *args], capture_output=True, stdin=subprocess.DEVNULL, timeout=120)


def _commit(g: _Git, ref: str) -> str:
    if not isinstance(ref, str) or not re.fullmatch(r"[A-Za-z0-9._/-]+", ref) or ref.startswith("-"):
        raise ValueError("a ref must be a plain name or SHA")
    r = g.run("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
    out = _text(r.stdout).strip()
    if r.returncode != 0 or SHA40.fullmatch(out) is None:
        raise ValueError(f"{ref} does not name a commit")
    return out


def parse(output: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """(conflicted paths, unproven reasons) from legacy `git merge-tree` output. Split on "\\n" only (never splitlines, which also splits on
    other separators a file's content could contain). Entries count only directly after a header; markers only inside a hunk body."""
    lines = output.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    conflicted: set[str] = set()
    unproven: list[str] = []
    k = 0
    while k < len(lines):
        header = lines[k]
        if not _HEADER.match(header):
            unproven.append(f"unrecognised output line {header[:40]!r}")
            k += 1
            continue
        k += 1
        entries: dict[str, tuple[str, str, str]] = {}  # side -> (mode, sha, path)
        while k < len(lines) and (m := _ENTRY.match(lines[k])):
            entries[m.group(1)] = (m.group(2), m.group(3), m.group(4))
            k += 1
        body: list[str] = []
        while k < len(lines) and not _HEADER.match(lines[k]):
            body.append(lines[k])
            k += 1
        path = next((entries[x][2] for x in ("result", "our", "their", "base") if x in entries), None)
        marked = any(
            ln.startswith("+<<<<<<<") or _MARKER.match(ln) for ln in body
        )  # any marker length: a conflict-marker-size attribute can shorten it
        hunk = any(ln.startswith("@@") for ln in body)
        if path is None:
            unproven.append("a section with no path" + (" and a conflict marker" if marked else ""))
            continue
        if marked:
            conflicted.add(path)
        elif header.startswith("removed in"):
            base, ours, theirs = entries.get("base"), entries.get("our"), entries.get("their")
            survivor = ours or theirs
            if base is None or survivor is None:
                unproven.append(f"{path}: an unrecognised removal section")
            elif survivor[1] != base[1]:  # the surviving side changed what the other side deleted
                conflicted.add(path)
            elif survivor[0] != base[0]:  # same content but a changed mode (or type): a change the deletion would discard
                unproven.append(f"{path}: removed on one side, mode changed on the other")
        elif header == "merged":  # git merged it cleanly: provable only when no marker and every side agrees on the mode
            if len({entries[x][0] for x in entries}) != 1:
                unproven.append(f"{path}: merged with differing modes")
        elif header == "changed in both":
            modes = {entries[x][0] for x in entries}
            if not hunk or len(entries) != 3 or len(modes) != 1:
                unproven.append(f"{path}: binary, mode-only or unmerged change with no textual proof")
        elif header == "added in both":
            if "our" not in entries or "their" not in entries or entries["our"][:2] != entries["their"][:2]:
                unproven.append(f"{path}: different additions (content or mode) with no conflict marker")
        elif header.startswith("added in"):
            pass  # one side only: a clean addition
        else:
            unproven.append(f"{path}: an unclassified section")
    return tuple(sorted(conflicted)), tuple(unproven)


def _paths(g: _Git, commit: str) -> frozenset[str]:
    r = g.run("ls-tree", "-r", "--name-only", "-z", commit)
    if r.returncode != 0:
        raise RuntimeError("ls-tree failed")
    out = r.stdout.decode("utf-8", "surrogateescape") if isinstance(r.stdout, bytes) else r.stdout
    return frozenset(p for p in out.split("\0") if p)


def _dir_file_clashes(a: frozenset[str], b: frozenset[str]) -> tuple[str, ...]:
    """Paths that are a file on one side and a directory on the other (the legacy merge-tree does not model this)."""
    dirs_a = {d for p in a for d in _parents(p)}
    dirs_b = {d for p in b for d in _parents(p)}
    return tuple(sorted((a & dirs_b) | (b & dirs_a)))


def _parents(path: str) -> list[str]:
    parts = path.split("/")
    return ["/".join(parts[:n]) for n in range(1, len(parts))]


def report(repo: str, target: str, source: str, runner: Callable[..., subprocess.CompletedProcess] | None = None) -> Report:
    """Would merging `source` into `target` conflict textually? Raises ValueError for a ref that is not a commit; never writes anything."""
    g = _Git(repo, runner)
    t, s = _commit(g, target), _commit(g, source)
    base = g.run("merge-base", t, s)
    if base.returncode != 0 or SHA40.fullmatch(_text(base.stdout).strip()) is None:
        raise ValueError("the two commits share no merge base")
    out = g.run("merge-tree", _text(base.stdout).strip(), t, s)
    if out.returncode != 0:
        raise RuntimeError(f"merge-tree failed with exit {out.returncode}")
    files, unproven = parse(_text(out.stdout))
    if _text(out.stderr).strip():
        unproven = (*unproven, "merge-tree wrote a warning or error to stderr")
    pt, ps, pb = _paths(g, t), _paths(g, s), _paths(g, _text(base.stdout).strip())
    clashes = _dir_file_clashes(pt, ps)
    if clashes:
        unproven = (*unproven, "directory/file clash: " + ", ".join(clashes)[:200])
    gone = sorted(pb - pt - ps)  # deleted on BOTH sides: a rename/rename or a rename the legacy output does not show
    if gone:
        unproven = (*unproven, "removed on both sides (possible rename): " + ", ".join(gone)[:200])
    if any("\n" in x for x in pt | ps | pb):  # the legacy text output cannot carry such a name unambiguously
        unproven = (*unproven, "a path contains a newline")
    banned = tuple(f for f in files if ca.forbidden(f))
    if files:
        return Report(CONFLICT, files, banned, f"{len(files)} conflicted file(s)" + ("; plus unproven cases" if unproven else ""))
    if unproven:
        return Report(PROVISIONAL, (), (), "unproven, held: " + "; ".join(unproven)[:300])
    return Report(CLEAN, (), (), "textually clean; semantic breakage is only visible to CI on the merged head")


def _text(x: object) -> str:
    return x.decode("utf-8", "surrogateescape") if isinstance(x, bytes) else str(x or "")


def plan_no_api(rep: Report) -> Decision:
    """The no-model outcome: any conflict is a human's. Never a patch, a push or a label write; the caller sets the hold."""
    if rep.status == PROVISIONAL:
        return Decision("NEEDS_HUMAN", HOLD_NEEDS_HUMAN, (rep.reason,))
    if rep.status == CONFLICT:
        why = ["textual conflict: " + ", ".join(rep.files)[:300]]
        if rep.forbidden:
            why.append("forbidden path in conflict (never auto-resolved): " + ", ".join(rep.forbidden)[:300])
        return Decision("NEEDS_HUMAN", HOLD_NEEDS_HUMAN, tuple(why))
    if rep.status == CLEAN:
        return Decision(CLEAN, None, (rep.reason,))
    return Decision("NEEDS_HUMAN", HOLD_NEEDS_HUMAN, ("the conflict report is not recognised",))
