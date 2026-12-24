"""Textual merge-conflict report for a sync, with no model call (CIB-158, DESIGN-NOTE section 12 item 6; offline, read-only).

`report` runs exactly three read-only git commands (`rev-parse`, `merge-base`, and `merge-tree <base> <target> <source>` in its legacy
three-argument form, which prints the merge result without writing anything) and classifies the outcome:

- CLEAN: the merge is textually clean. This says nothing about SEMANTIC breakage: two clean hunks can still break the build, and only the
  existing CI on the merged head can show that. A caller must never read CLEAN as "safe to hand off".
- CONFLICT: one or more files conflict (content markers, or delete versus modify). Files that the model boundary forbids touching
  (`claude_adapter.forbidden`: workflows, scripts, lock files, policy files, the ledger) are listed separately: never auto-resolved.

With no API available (the shipped default), `plan_no_api` turns any CONFLICT into the hold `sync:needs-human` with this report; it never
applies a patch, writes a ref, labels or comments. Standard library only; no network.
"""

from __future__ import annotations

import re
import subprocess
from collections.abc import Callable
from typing import NamedTuple

import claude_adapter as ca

SHA40 = re.compile(r"[0-9a-f]{40}")
ALLOWED = ("rev-parse", "merge-base", "merge-tree")
HOLD_NEEDS_HUMAN = "sync:needs-human"
CLEAN, CONFLICT = "CLEAN", "CONFLICT"
_HEADER = re.compile(r"^(added in (?:local|remote|both)|removed in (?:local|remote)|changed in both)$")
_ENTRY = re.compile(r"^  (base|our|their)\s+\d+ [0-9a-f]{40} (.+)$")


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
        return self._run(["git", "-C", self.repo, *args], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120)


def _commit(g: _Git, ref: str) -> str:
    if not isinstance(ref, str) or not re.fullmatch(r"[A-Za-z0-9._/-]+", ref) or ref.startswith("-"):
        raise ValueError("a ref must be a plain name or SHA")
    r = g.run("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
    out = r.stdout.strip()
    if r.returncode != 0 or SHA40.fullmatch(out) is None:
        raise ValueError(f"{ref} does not name a commit")
    return out


def parse(output: str) -> tuple[str, ...]:
    """Conflicted paths in legacy `git merge-tree` output."""
    sections: list[tuple[str, list[str]]] = []
    for line in output.splitlines():
        if _HEADER.match(line):
            sections.append((line, []))
        elif sections:
            sections[-1][1].append(line)
    conflicted: set[str] = set()
    for header, lines in sections:
        entries: dict[str, str] = {}
        for ln in lines:
            m = _ENTRY.match(ln)
            if m:
                entries[m.group(1)] = m.group(2)
        path = entries.get("our") or entries.get("their") or entries.get("base")
        if path is None:
            continue
        marked = any(ln.startswith("+<<<<<<<") for ln in lines)
        # added in both with different content and no markers cannot occur; a removal against a surviving side is delete/modify
        delete_modify = header.startswith("removed in") and "base" in entries and ("our" in entries or "their" in entries)
        if marked or delete_modify:
            conflicted.add(path)
    return tuple(sorted(conflicted))


def report(repo: str, target: str, source: str, runner: Callable[..., subprocess.CompletedProcess] | None = None) -> Report:
    """Would merging `source` into `target` conflict textually? Raises ValueError for a ref that is not a commit; never writes anything."""
    g = _Git(repo, runner)
    t, s = _commit(g, target), _commit(g, source)
    base = g.run("merge-base", t, s)
    if base.returncode != 0 or SHA40.fullmatch(base.stdout.strip()) is None:
        raise ValueError("the two commits share no merge base")
    out = g.run("merge-tree", base.stdout.strip(), t, s)
    if out.returncode != 0:
        raise RuntimeError(f"merge-tree failed with exit {out.returncode}")
    files = parse(out.stdout)
    if not files:
        return Report(CLEAN, (), (), "textually clean; semantic breakage is only visible to CI on the merged head")
    banned = tuple(f for f in files if ca.forbidden(f))
    return Report(CONFLICT, files, banned, f"{len(files)} conflicted file(s)")


def plan_no_api(rep: Report) -> Decision:
    """The no-model outcome: any conflict is a human's. Never a patch, a push or a label write; the caller sets the hold."""
    if rep.status == CONFLICT:
        why = ["textual conflict: " + ", ".join(rep.files)[:300]]
        if rep.forbidden:
            why.append("forbidden path in conflict (never auto-resolved): " + ", ".join(rep.forbidden)[:300])
        return Decision("NEEDS_HUMAN", HOLD_NEEDS_HUMAN, tuple(why))
    if rep.status == CLEAN:
        return Decision(CLEAN, None, (rep.reason,))
    return Decision("NEEDS_HUMAN", HOLD_NEEDS_HUMAN, ("the conflict report is not recognised",))
