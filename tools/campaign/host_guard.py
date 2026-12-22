"""Host and resource identity gate for host-local campaign actions (CIB-57). Rules: docs/engineering/HOST-AWARE-COORDINATION.md.

`host_coordination` answers "which machine is this and is a resource host-local". This module is the live wiring of that answer: before
the campaign scripts act on a host-local resource (disk reclaim, the admission check, the lane runner and its job registry, orphan
reaping, Docker caches) they ask a `HostGuard` for a `Verdict`. The guard never assumes:

* the IOPlatformUUID must be readable (a hostname is a weak fallback and never acknowledges);
* the first verified host is pinned in `<state dir>/host-binding.json`; later runs must match the pinned UUID and CPU architecture;
* Docker needs a LOCAL endpoint with a readable daemon id, pinned the same way;
* anything else is `NOT_ACKNOWLEDGED`: the action is refused (not guessed), and the refusal is recorded once per distinct reason in
  `<state dir>/host-guard.jsonl`. Reading and reconciling never need an acknowledgement; only the host-local ACTION is refused.

Architecture is a consistency check against the pin, never an identity (two machines can share it).
"""

import json
import os
import platform
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import host_coordination as hc

ACKNOWLEDGED = "ACKNOWLEDGED"
NOT_ACKNOWLEDGED = "NOT_ACKNOWLEDGED"
BINDING_FILE = "host-binding.json"
LOG_FILE = "host-guard.jsonl"
LAST_FILE = "host-guard-last.json"
UNAME_ARGV = ("uname", "-m")


@dataclass(frozen=True)
class Verdict:
    ok: bool
    status: str
    kind: str
    resource: str | None
    reason: str
    host_key: str | None = None
    arch: str | None = None

    def as_json(self) -> dict[str, Any]:
        return asdict(self)


HostCheck = Callable[[str, str | None], Verdict]


def allow_all(kind: str, resource: str | None = None) -> Verdict:
    """A test double: acknowledges everything. Production entry points never use it."""
    return Verdict(True, ACKNOWLEDGED, kind, resource, "test double")


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


class HostGuard:
    """One guard per state directory. Callable: `guard(kind, resource_id) -> Verdict`; never raises."""

    def __init__(
        self,
        home: Path,
        runner: hc.Runner = hc.default_runner,
        now: Callable[[], float] = time.time,
        arch: Callable[[], str] | None = None,
        bind: bool = True,
    ) -> None:
        self.home = home
        self.runner = runner
        self.now = now
        self._arch = arch
        self.bind = bind

    # -- identity ----------------------------------------------------------------------------------------------------------------
    def _architecture(self) -> str | None:
        if self._arch is not None:
            try:
                return self._arch() or None
            except Exception:  # noqa: BLE001 - an unreadable architecture is "unverified", never a crash
                return None
        out = hc._run(self.runner, UNAME_ARGV)  # noqa: SLF001 - the module's own "no answer is unverified" runner wrapper
        text = out.stdout.strip() if out is not None and out.returncode == 0 else ""
        return text or platform.machine() or None

    def _docker(self, host: hc.HostId) -> tuple[bool, str, str | None]:
        ctx = hc._run(self.runner, ("docker", "context", "show"))  # noqa: SLF001
        context = ctx.stdout.strip() if ctx is not None and ctx.returncode == 0 else ""
        if not context:
            return False, "docker context unknown", None
        ep = hc.docker_endpoint_identity(context, self.runner, host)
        if not ep.local:
            return False, f"docker endpoint {ep.endpoint or 'unknown'} is not proven local to this host", None
        if ep.daemon_id is None:
            return False, "docker daemon id unreadable", None
        return True, "", ep.daemon_id

    # -- the verdict -------------------------------------------------------------------------------------------------------------
    def __call__(self, kind: str, resource: str | None = None) -> Verdict:
        try:
            v = self._decide(kind, resource)
        except Exception as e:  # noqa: BLE001 - fail closed: an unexpected failure is a refusal, not an acknowledgement
            v = Verdict(False, NOT_ACKNOWLEDGED, kind, resource, f"guard error {type(e).__name__}: {e}")
        self._record(v)
        return v

    def _decide(self, kind: str, resource: str | None) -> Verdict:
        host = hc.host_identity(self.runner)
        key = host.key
        arch = self._architecture()

        def no(why: str) -> Verdict:
            return Verdict(False, NOT_ACKNOWLEDGED, kind, resource, why, key, arch)

        if key is None:
            return no("host identity unverified (IOPlatformUUID unreadable): refusing instead of assuming")
        if arch is None:
            return no("cpu architecture unreadable")
        binding = _read_json(self.home / BINDING_FILE)
        resources: dict[str, Any] = {}
        if binding is not None:
            if binding.get("uuid") != key:
                return no(f"host mismatch: state bound to {binding.get('uuid')}, this machine is {key}")
            if binding.get("arch") != arch:
                return no(f"architecture mismatch: state bound to {binding.get('arch')}, this process reports {arch}")
            raw = binding.get("resources")
            resources = raw if isinstance(raw, dict) else {}
        pin_new: dict[str, str] = {}
        if kind == "docker":
            ok, why, daemon = self._docker(host)
            if not ok or daemon is None:
                return no(why)
            if "docker" in resources and resources["docker"] != daemon:
                return no(f"docker daemon mismatch: state bound to {resources['docker']}, endpoint answers {daemon}")
            if "docker" not in resources:
                pin_new["docker"] = daemon
        elif hc.classify_resource(kind) == "shared":
            return no(f"{kind} is a shared resource: host identity does not decide it")
        if self.bind and (binding is None or pin_new):
            self._write_binding(key, arch, {**resources, **pin_new}, binding)
        reason = "bound this machine" if binding is None and self.bind else "matches the pinned host"
        return Verdict(True, ACKNOWLEDGED, kind, resource, reason, key, arch)

    def _write_binding(self, key: str, arch: str, resources: dict[str, Any], previous: dict[str, Any] | None) -> None:
        try:
            self.home.mkdir(parents=True, exist_ok=True)
            bound = previous.get("bound_at") if previous else None
            _atomic_write(
                self.home / BINDING_FILE,
                json.dumps({"uuid": key, "arch": arch, "resources": resources, "bound_at": bound or self.now()}, indent=1, sort_keys=True),
            )
        except OSError:
            pass  # the verdict does not depend on being able to persist the pin

    def _record(self, v: Verdict) -> None:
        """Append a record when the (kind, status, reason) for this kind CHANGED: a repeated refusal is one line, not one per tick."""
        try:
            last = _read_json(self.home / LAST_FILE) or {}
            sig = f"{v.status}|{v.resource}|{v.reason}"
            if last.get(v.kind) == sig:
                return
            self.home.mkdir(parents=True, exist_ok=True)
            with (self.home / LOG_FILE).open("a", encoding="utf-8") as fh:
                fh.write(json.dumps({"ts": self.now(), **v.as_json()}, sort_keys=True) + "\n")
            last[v.kind] = sig
            _atomic_write(self.home / LAST_FILE, json.dumps(last, sort_keys=True))
        except OSError:
            pass


def refusal(v: Verdict) -> dict[str, Any]:
    """The JSON a CLI prints when it declines to act."""
    return {"ran": False, "status": v.status, "kind": v.kind, "reason": v.reason}


def guarded_admission(admit: Callable[[str], tuple[str, str]], check: HostCheck) -> Callable[[str], tuple[str, str]]:
    """Wrap an admission checker: on a host that is not acknowledged the answer is REFUSE (the lane backs off and retries), never ADMIT."""

    def wrapped(weight: str) -> tuple[str, str]:
        v = check("resource_admission", None)
        if not v.ok:
            return "REFUSE", f"{NOT_ACKNOWLEDGED}: {v.reason}"
        return admit(weight)

    return wrapped
