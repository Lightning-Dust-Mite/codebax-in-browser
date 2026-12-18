"""Host-aware session discovery and resource routing (CIB-57). Rules: docs/engineering/HOST-AWARE-COORDINATION.md.

Peer sessions can be visible from a different physical machine than the one a resource lives on (an Intel Mac and an M3 Max both list the
same peers). Before a resource-coordination request goes out this module answers: which machine am I on, which machine is each peer on,
is the resource host-local or genuinely shared, and which peers must therefore be asked.

Pure functions plus small state holders; stdlib only. Every command goes through an injected `Runner` (argv in, `CommandResult` out), so
tests never start `ioreg` or `docker` and nothing here touches the network. Identity is NEVER derived from session visibility, project
name, account, username or CPU architecture: `Peer` carries those fields only so a caller can pass them through, and nothing reads them.

Not wired into tick, stop_gate or lane in this change: it is an importable module. A peer's host is trusted only when it answered a
fresh `HOSTID?` probe (see `ProbeLedger`); silence is "unverified", which never blocks and never counts as consent.
"""

import argparse
import json
import re
import secrets
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any, NamedTuple, TextIO

IOREG_ARGV = ("ioreg", "-rd1", "-c", "IOPlatformExpertDevice")
HOSTNAME_ARGV = ("hostname",)
UUID_RE = re.compile(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}")
_IOREG_UUID_RE = re.compile(r'"IOPlatformUUID"\s*=\s*"([^"]+)"')
_CONTEXT_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
_NONCE_RE = re.compile(r"[0-9A-Za-z]{8,64}")
_DAEMON_RE = re.compile(r"[0-9A-Za-z:._-]{1,128}")


def _valid_daemon(token: str) -> bool:
    """`none` (canonical lowercase) is the wire marker for "no daemon"; any casing of it is refused as a daemon id."""
    return _DAEMON_RE.fullmatch(token) is not None and token.lower() != "none"


HOST_LOCAL_KINDS = frozenset({"disk", "ram", "swap", "process", "worktree", "docker", "resource_admission"})
SHARED_KINDS = frozenset({"repository", "remote_service", "deployment", "cloud", "shared_infra"})
HOST_DERIVED_KINDS = frozenset({"disk", "ram", "swap", "process", "resource_admission"})  # identity IS the host key
OVERLAP_KINDS = frozenset({"docker", "worktree"})  # same-host peers must also declare the same resource identity


class CommandResult(NamedTuple):
    returncode: int
    stdout: str


Runner = Callable[[Sequence[str]], CommandResult]


def _run(runner: Runner, argv: Sequence[str]) -> CommandResult | None:
    """Any runner failure, or a result of the wrong shape, is "no answer": callers treat it as unverified and nothing here raises."""
    try:
        res = runner(argv)
        code, out = res[0], res[1]
    except Exception:
        return None
    if not isinstance(code, int) or isinstance(code, bool) or not isinstance(out, str):
        return None
    return CommandResult(code, out)


@dataclass(frozen=True)
class HostId:
    """`uuid` is the IOPlatformUUID (verified). A hostname-only identity is flagged `verified=False`: a hostname is not unique."""

    uuid: str | None
    hostname: str | None = None
    verified: bool = False

    @property
    def key(self) -> str | None:
        return self.uuid.lower() if self.verified and self.uuid else None


def host_identity(runner: Runner) -> HostId:
    out = _run(runner, IOREG_ARGV)
    if out is not None and out.returncode == 0:
        match = _IOREG_UUID_RE.search(out.stdout)
        if match and UUID_RE.fullmatch(match.group(1)):
            return HostId(uuid=match.group(1).lower(), verified=True)
    name = _run(runner, HOSTNAME_ARGV)
    hostname = name.stdout.strip() if name is not None and name.returncode == 0 and name.stdout.strip() else None
    return HostId(uuid=None, hostname=hostname, verified=False)


@dataclass(frozen=True)
class DockerEndpoint:
    context: str
    endpoint: str | None
    local: bool
    daemon_id: str | None
    host_id: HostId | None  # the machine the daemon runs on; None when it cannot be shown


def docker_endpoint_identity(
    context_name: str,
    runner: Runner,
    local_host: HostId | None = None,
    proven_local_daemon_ids: frozenset[str] = frozenset(),
) -> DockerEndpoint:
    """`unix://` and `npipe://` endpoints are this machine. `tcp://`, `ssh://` and anything else are ANOTHER host unless the daemon id they
    answer is one the caller has already proven local (`proven_local_daemon_ids`). A context NAME proves nothing: two contexts can share a
    socket, and the same name can point at different machines."""
    if not _CONTEXT_RE.fullmatch(context_name):
        return DockerEndpoint(context_name, None, False, None, None)
    ep = _run(runner, ("docker", "context", "inspect", context_name, "--format", "{{.Endpoints.docker.Host}}"))
    endpoint = ep.stdout.strip() if ep is not None and ep.returncode == 0 and ep.stdout.strip() else None
    daemon_id: str | None = None
    di = _run(runner, ("docker", "--context", context_name, "info", "--format", "{{.ID}}"))
    if di is not None and di.returncode == 0 and _valid_daemon(di.stdout.strip()):
        daemon_id = di.stdout.strip()
    scheme = endpoint.split("://", 1)[0].lower() if endpoint and "://" in endpoint else None
    local = scheme in ("unix", "npipe") or (daemon_id is not None and daemon_id in proven_local_daemon_ids)
    host = local_host if local and local_host is not None and local_host.verified else None
    return DockerEndpoint(context_name, endpoint, local, daemon_id, host)


def same_docker_daemon(a: DockerEndpoint, b: DockerEndpoint) -> bool:
    return a.daemon_id is not None and a.daemon_id == b.daemon_id


def same_docker_host(a: DockerEndpoint, b: DockerEndpoint) -> bool:
    ka = a.host_id.key if a.host_id else None
    kb = b.host_id.key if b.host_id else None
    return ka is not None and ka == kb


def classify_resource(kind: str) -> str:
    """`host-local`, `shared` or `unknown`. An unknown kind is routed like a host-local one (never broadcast across machines)."""
    if kind in HOST_LOCAL_KINDS:
        return "host-local"
    if kind in SHARED_KINDS:
        return "shared"
    return "unknown"


@dataclass(frozen=True)
class Resource:
    kind: str
    identity: str | None = None  # docker: daemon id; worktree: its absolute path; None when not established


# --- host-probe handshake -------------------------------------------------------------------------------------------------------------


class ProbeAnswer(NamedTuple):
    host_uuid: str
    nonce: str
    docker_daemon_id: str | None


def probe_text(nonce: str) -> str:
    return f"HOSTID? {nonce}"


def answer_probe(text: str, host: HostId, docker_daemon_id: str | None = None) -> str | None:
    """What a session replies. It answers only with a verified host uuid; a session that cannot prove one stays silent (unverified)."""
    parts = text.strip().split(" ")
    if len(parts) != 2 or parts[0] != "HOSTID?" or not _NONCE_RE.fullmatch(parts[1]) or not host.verified or host.uuid is None:
        return None
    return f"HOSTID {host.uuid.lower()} {parts[1]} {docker_daemon_id or 'none'}"


def parse_answer(text: str) -> ProbeAnswer | None:
    parts = text.strip().split(" ")
    if len(parts) != 4 or parts[0] != "HOSTID" or not UUID_RE.fullmatch(parts[1]) or not _NONCE_RE.fullmatch(parts[2]):
        return None
    daemon = parts[3]
    if daemon != "none" and not _valid_daemon(daemon):
        return None
    return ProbeAnswer(parts[1].lower(), parts[2], None if daemon == "none" else daemon)


class ProbeRejected(Exception):
    pass


@dataclass
class ProbeLedger:
    """One outstanding single-use nonce per peer, never shared between peers. An answer is accepted once,
    for the nonce issued to THAT peer; a replay, a different
    peer's answer or a stale nonce is rejected. A nonce proves freshness, not authenticity: see the limits in the doc."""

    nonce_source: Callable[[], str] = lambda: secrets.token_hex(8)
    _issued: dict[str, str] = field(default_factory=lambda: {})

    def issue(self, peer: str) -> str:
        nonce = self.nonce_source()
        if not _NONCE_RE.fullmatch(nonce):
            raise ProbeRejected("nonce source produced a nonce that is not 8-64 alphanumeric characters")
        if any(other != peer and issued == nonce for other, issued in self._issued.items()):
            raise ProbeRejected("nonce already issued to another peer: refusing to reuse it")
        self._issued[peer] = nonce
        return probe_text(nonce)

    def verify(self, peer: str, text: str) -> ProbeAnswer:
        expected = self._issued.get(peer)
        if expected is None:
            raise ProbeRejected("no probe outstanding for this peer (replay or unsolicited answer)")
        answer = parse_answer(text)
        if answer is None:
            raise ProbeRejected("malformed answer")
        if answer.nonce != expected:
            raise ProbeRejected("nonce mismatch")
        del self._issued[peer]
        return answer


# --- routing --------------------------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Peer:
    """`host_uuid` / `docker_daemon_id` are set ONLY from an answer `ProbeLedger.verify` accepted; None means unverified. `name`, `arch`,
    `username` and `project` are display data: routing never reads them."""

    name: str
    host_uuid: str | None = None
    docker_daemon_id: str | None = None
    resource_ids: frozenset[str] = frozenset()
    arch: str | None = None
    username: str | None = None
    project: str | None = None


@dataclass(frozen=True)
class Request:
    resource: Resource
    origin: HostId


@dataclass
class Route:
    coordinate: list[str] = field(default_factory=lambda: [])
    skip_remote: list[str] = field(default_factory=lambda: [])
    skip_unrelated: list[str] = field(default_factory=lambda: [])
    unverified: list[str] = field(default_factory=lambda: [])
    reasons: dict[str, str] = field(default_factory=lambda: {})


def _declared(peer: Peer) -> frozenset[str]:
    return peer.resource_ids | ({peer.docker_daemon_id} if peer.docker_daemon_id else frozenset())


def route(request: Request, peers: Sequence[Peer]) -> Route:
    """Unverified peers are listed but never block and never count as consent. Local evidence (processes, disk, the daemon itself) is
    the caller's job whatever this returns."""
    out = Route()
    cls = classify_resource(request.resource.kind)
    origin = request.origin.key
    for p in peers:
        if cls == "shared":
            out.coordinate.append(p.name)
            out.reasons[p.name] = "shared resource: cross-host coordination is appropriate"
        elif origin is None:
            out.unverified.append(p.name)
            out.reasons[p.name] = "originating host is not verified: no peer can be placed on it"
        elif p.host_uuid is None:
            out.unverified.append(p.name)
            out.reasons[p.name] = "peer host not verified (no accepted HOSTID answer): not blocking, not consent"
        elif p.host_uuid.lower() != origin:
            out.skip_remote.append(p.name)
            out.reasons[p.name] = "verified on a different physical host: the host-local resource is not theirs"
        elif (
            request.resource.kind in OVERLAP_KINDS
            and request.resource.identity
            and _declared(p)
            and request.resource.identity not in _declared(p)
        ):
            out.skip_unrelated.append(p.name)
            out.reasons[p.name] = "same host but declared a different resource identity"
        else:
            out.coordinate.append(p.name)
            out.reasons[p.name] = "verified on the same host" + (" as unknown-kind resource" if cls == "unknown" else "")
    return out


@dataclass(frozen=True)
class Objection:
    peer: Peer
    evidence: str  # what the objector observed (a process, a container, a path); empty means a bare "no"


def blocks_local_recovery(objection: Objection, local_host: HostId, resource: Resource) -> bool:
    """True only for an objector proven on THIS host whose declared resource identity overlaps, with evidence. A remote, unverified,
    evidence-free or non-overlapping objection never blocks local recovery. Host-derived kinds (disk, ram, swap, process,
    resource_admission) carry no separate identity: a verified same-host objector with evidence blocks, anything else does not.
    For a genuinely shared resource the host test is dropped
    (overlap plus evidence is enough)."""
    if not objection.evidence.strip():
        return False
    if resource.kind in HOST_DERIVED_KINDS:
        # Identified by the machine itself: the identity is the local host key, the peer's declaration is its verified host.
        local = local_host.key
        host = objection.peer.host_uuid
        if local is None or host is None or host.lower() != local:
            return False
        return resource.identity is None or resource.identity.lower() == local
    if resource.identity is None or resource.identity not in _declared(objection.peer):
        return False
    if classify_resource(resource.kind) == "shared":
        return True
    local = local_host.key
    return local is not None and objection.peer.host_uuid is not None and objection.peer.host_uuid.lower() == local


# --- acknowledgement ------------------------------------------------------------------------------------------------------------------

SENT = "SENT"
DELIVERED_UNCONFIRMED = "DELIVERED_UNCONFIRMED"
ACKED = "ACKED"
OBJECTED = "OBJECTED"
NO_REPLY = "NO_REPLY"
_OPEN = (SENT, DELIVERED_UNCONFIRMED, NO_REPLY)  # a late reply may still arrive after NO_REPLY


@dataclass
class _Message:
    state: str
    deadline: float


class AckTracker:
    """A sent message is not a read message, and silence is neither consent nor proof a resource is unused. Only an explicit reply from
    the addressed peer moves a message to ACKED or OBJECTED; elapsed time only ever yields NO_REPLY."""

    def __init__(self) -> None:
        self._m: dict[tuple[str, str], _Message] = {}

    def send(self, message_id: str, peer: str, now: float, timeout_s: float) -> None:
        self._m[(message_id, peer)] = _Message(SENT, now + timeout_s)

    def state(self, message_id: str, peer: str) -> str | None:
        m = self._m.get((message_id, peer))
        return m.state if m else None

    def delivered(self, message_id: str, peer: str) -> bool:
        m = self._m.get((message_id, peer))
        if m is None or m.state != SENT:
            return False
        m.state = DELIVERED_UNCONFIRMED
        return True

    def _reply(self, message_id: str, peer: str, new: str) -> bool:
        m = self._m.get((message_id, peer))
        if m is None or m.state not in _OPEN:
            return False
        m.state = new
        return True

    def ack(self, message_id: str, peer: str) -> bool:
        return self._reply(message_id, peer, ACKED)

    def object(self, message_id: str, peer: str) -> bool:
        return self._reply(message_id, peer, OBJECTED)

    def expire(self, now: float) -> list[tuple[str, str]]:
        expired: list[tuple[str, str]] = []
        for key, m in self._m.items():
            if m.state in (SENT, DELIVERED_UNCONFIRMED) and now >= m.deadline:
                m.state = NO_REPLY
                expired.append(key)
        return expired

    def consent(self, message_id: str, peer: str) -> bool:
        return self.state(message_id, peer) == ACKED


# --- command line (for a coordinating session to verify hosts before sending resource messages) ---------------------------------------


def default_runner(argv: Sequence[str]) -> CommandResult:
    """The only place a real command runs. Used when the CLI is run by hand; tests inject a fake runner instead."""
    proc = subprocess.run(list(argv), capture_output=True, text=True, timeout=15, check=False)
    return CommandResult(proc.returncode, proc.stdout)


def _host_json(host: HostId) -> dict[str, Any]:
    return {"uuid": host.uuid, "hostname": host.hostname, "verified": host.verified, "key": host.key}


def _peer_from_entry(entry: dict[str, Any], ledger: ProbeLedger, nonces: dict[str, str]) -> tuple[Peer, str | None]:
    """Build a Peer from a file entry. Host fields are taken ONLY from a `HOSTID` answer the ledger accepts for the entry's nonce; the
    entry's own host_uuid/docker_daemon_id keys are ignored. Returns the peer and, when an answer was given but rejected, why."""
    name = str(entry["name"])
    resource_ids = frozenset(str(x) for x in entry.get("resource_ids", ()))
    answer, nonce = entry.get("answer"), entry.get("nonce")
    if not isinstance(answer, str) or not isinstance(nonce, str):
        return Peer(name=name, resource_ids=resource_ids), None
    if nonce in nonces.values():
        return Peer(name=name, resource_ids=resource_ids), "nonce already used for another peer in this file"
    nonces[name] = nonce
    try:
        ledger.issue(name)
        accepted = ledger.verify(name, answer)
    except ProbeRejected as exc:
        return Peer(name=name, resource_ids=resource_ids), str(exc)
    return Peer(name, accepted.host_uuid, accepted.docker_daemon_id, resource_ids), None


def cmd_whoami(runner: Runner, out: TextIO) -> int:
    host = host_identity(runner)
    ctx = _run(runner, ("docker", "context", "show"))
    context = ctx.stdout.strip() if ctx is not None and ctx.returncode == 0 else ""
    docker_json: dict[str, Any] | None = None
    if context:
        ep = docker_endpoint_identity(context, runner, host)
        docker_json = {
            "context": ep.context,
            "endpoint": ep.endpoint,
            "local": ep.local,
            "daemon_id": ep.daemon_id,
            "host": _host_json(ep.host_id) if ep.host_id else None,
        }
    json.dump({"host": _host_json(host), "docker": docker_json}, out, indent=2)
    out.write("\n")
    return 0


def _load_entries(peers_file: str) -> tuple[list[dict[str, Any]] | None, str]:
    """Read and validate the peers file. Returns (entries, "") or (None, reason); never raises."""
    try:
        with open(peers_file, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError) as exc:  # ValueError covers JSONDecodeError and UnicodeDecodeError
        return None, f"cannot read peers file: {exc}"
    if not isinstance(data, list):
        return None, "peers file must be a JSON list of objects"
    seen: set[str] = set()
    for i, e in enumerate(data):
        if not isinstance(e, dict):
            return None, f"entry {i} is not an object"
        name = e.get("name")
        if not isinstance(name, str) or not name:
            return None, f"entry {i}: name must be a non-empty string"
        if name in seen:
            return None, f"duplicate peer name {name!r}"
        seen.add(name)
        ids = e.get("resource_ids", [])
        if not isinstance(ids, list) or not all(isinstance(x, str) for x in ids):
            return None, f"entry {name!r}: resource_ids must be a list of strings"
    return data, ""


def cmd_route(peers_file: str, kind: str, resource_id: str | None, runner: Runner, out: TextIO) -> int:
    entries, problem = _load_entries(peers_file)
    if entries is None:
        sys.stderr.write(f"route: {problem}\n")
        return 2
    nonces: dict[str, str] = {}
    current: list[str] = []
    ledger = ProbeLedger(nonce_source=lambda: nonces[current[0]])
    peers: list[Peer] = []
    rejected: dict[str, str] = {}
    for entry in entries:
        current[:] = [str(entry["name"])]
        peer, why = _peer_from_entry(entry, ledger, nonces)
        peers.append(peer)
        if why:
            rejected[peer.name] = why
    result = route(Request(Resource(kind, resource_id), host_identity(runner)), peers)
    json.dump({"route": asdict(result), "rejected_answers": rejected}, out, indent=2)
    out.write("\n")
    return 0


def cmd_probe_new(peer_name: str, out: TextIO) -> int:
    out.write(ProbeLedger().issue(peer_name) + "\n")
    return 0


def main(argv: Sequence[str] | None = None, runner: Runner = default_runner, out: TextIO | None = None) -> int:
    parser = argparse.ArgumentParser(prog="host_coordination", description="Verify physical hosts before resource coordination messages.")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("whoami", help="print local host identity and the current docker context endpoint identity as JSON")
    r = sub.add_parser("route", help="route a resource request over peers read from a JSON file")
    r.add_argument("--peers-file", required=True)
    r.add_argument("--kind", required=True)
    r.add_argument("--resource-id")
    pn = sub.add_parser("probe-new", help="print a fresh HOSTID? probe line for a peer")
    pn.add_argument("--peer", required=True)
    args = parser.parse_args(argv)
    stream = out if out is not None else sys.stdout
    if args.command == "whoami":
        return cmd_whoami(runner, stream)
    if args.command == "route":
        return cmd_route(args.peers_file, args.kind, args.resource_id, runner, stream)
    return cmd_probe_new(args.peer, stream)


if __name__ == "__main__":
    sys.exit(main())
