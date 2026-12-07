#!/usr/bin/env python3
"""Check that the owner version-branch policy actually installed on this machine registers this repository's version branches.

Why: the merge gate (coding-agent-environment/scripts/owner-merge-gate.py) refuses every non-default base unless the owner policy file
lists it. A missing or incomplete file silently stops all merges into a version branch (CIB-145). This check loads the installed file
with the gate's OWN loader (authoritative: same ownership, mode and schema rules) and compares it to the expected list below.
It only reads. It never writes the policy and never talks to GitHub.

Exit codes: 0 registered, 1 policy missing/invalid/incomplete/unsafe, 2 gate loader not found (cannot verify: NOT_VERIFIED).
"""
import argparse
import importlib.util
import json
import os
import sys

REPO = "Lightning-Dust-Mite/codebax-in-browser"
EXPECTED = {"mvp-1.0": "1.0", "mvp-1.1": "1.1", "mvp-2.0": "2.0", "mvp-2.1": "2.1", "mvp-3.0": "3.0"}
FORBIDDEN = {"main", "master", "gh-pages"}
GATE_DEFAULT = "~/coding-agent-environment/scripts/owner-merge-gate.py"
POLICY_DEFAULT = "~/.config/coding-agent-environment/local/version-branches.json"


def load_gate(path):
    full = os.path.expanduser(path)
    if not os.path.isfile(full):
        return None
    spec = importlib.util.spec_from_file_location("owner_merge_gate", full)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def compare(registered, expected=EXPECTED, forbidden=FORBIDDEN):
    """Pure comparison. `registered` is a set of branch names for the repo. Returns a list of problems (empty means OK)."""
    problems = [f"version branch {b} is not registered" for b in sorted(set(expected) - registered)]
    problems += [f"{b} must never be registered as a version integration branch" for b in sorted(registered & forbidden)]
    problems += [f"unexpected branch {b} registered (not in the approved scope)" for b in sorted(registered - set(expected) - forbidden)]
    return problems


def check(policy, gate_path, root=None):
    gate = load_gate(gate_path)
    if gate is None:
        return 2, [f"gate loader not found at {gate_path}: cannot verify"]
    try:
        loaded = gate.read_version_policy(policy, True, root)
    except FileNotFoundError:
        return 1, [f"version policy missing: {policy} (the gate refuses every non-default base without it)"]
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        return 1, [f"version policy invalid or unsafe: {exc}"]
    entry = (loaded or {}).get(REPO.lower())
    if entry is None:
        return 1, [f"{REPO} is not in the version policy"]
    problems = compare(set(entry["branches"]))
    return (1 if problems else 0), problems


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--policy", default=POLICY_DEFAULT)
    ap.add_argument("--gate", default=GATE_DEFAULT)
    args = ap.parse_args(argv)
    code, problems = check(args.policy, args.gate)
    print("version policy: " + ("REGISTERED" if code == 0 else "NOT_VERIFIED" if code == 2 else "FAIL"))
    for p in problems:
        print(f"  - {p}")
    return code


if __name__ == "__main__":
    sys.exit(main())
