# Host-aware session discovery and resource routing (CIB-57)

Status: module, CLI and tests PASS locally. Live wiring (CIB-57, 2026-12-20): `tools/campaign/host_guard.py`, see "Live wiring" below;
LOCAL_EQUIVALENT_PASS only (CI runs only `test_campaign_resume`). Code: `tools/campaign/host_coordination.py`.
Tests: `tools/campaign/test_host_coordination.py`, `test_host_guard.py`.

## Rule

Peer sessions are listed by the session tools regardless of which physical machine they run on. Visibility says nothing about where a
resource lives. Before any resource-coordination request:

1. Verify the originating physical host (IOPlatformUUID from `ioreg -rd1 -c IOPlatformExpertDevice`; a hostname is only a weak,
   unverified fallback and never produces an identity key).
2. Verify the receiving physical host (a fresh `HOSTID?` handshake answer, below).
3. Verify the actual resource identity and owner (Docker: the daemon ID from `docker info --format {{.ID}}`; a worktree: its path).
4. Establish whether the resource is genuinely shared.

Never use session visibility, project name, account, username or CPU architecture as identity. Two different machines can share all of
them.

## Incident

A Docker-maintenance notice was sent to every online peer. It reached AASM and Libra sessions that run on a different physical Mac
(M3 Max) from the one hosting the Docker daemon (Intel Mac). Libra objected, correctly noting its Docker daemon is another machine.
The request should never have gone there, and the objection must not have blocked local recovery. The regression test
`test_the_aasm_libra_incident_replay` replays this with synthetic hosts.

## Routing table

| Resource kind | Who is coordinated with |
|---|---|
| disk, ram, swap, process, worktree, docker, resource_admission (host-local) | verified same-host peers only; docker and worktree also need a non-conflicting declared resource identity |
| repository, remote_service, deployment, cloud, shared_infra (shared) | every peer, on any host |
| any other kind | handled as host-local (never broadcast across machines) |

`route(request, peers)` returns `coordinate`, `skip_remote` (verified on another host), `skip_unrelated` (same host, different declared
resource), `unverified` and per-peer `reasons`. Unverified peers never block and never count as consent. Local evidence (processes,
disk, the daemon itself) is still checked by the caller whatever the route says.

## Docker contexts

- `unix://` and `npipe://` endpoints are this machine. Contexts `default` and `desktop-linux` with different socket paths can be the
  same host, and the same daemon; the daemon ID decides.
- `tcp://` and `ssh://` endpoints are another host unless the daemon ID they answer is already proven local (`proven_local_daemon_ids`).
- The same context name on two machines is two different daemons.

## Blocking objections

`blocks_local_recovery(objection, local_host, resource)` is true only for an objector verified on this host, whose declared resource
identity overlaps the resource, with non-empty evidence. A remote, unverified, evidence-free or non-overlapping objection does not
block local recovery. For a genuinely shared resource the host test is dropped (overlap and evidence suffice).

Host-derived kinds (`disk`, `ram`, `swap`, `process`, `resource_admission`) have no separate resource identity: the machine is the
identity. For them the identity is the local host key and a peer's declaration is its verified host, so a same-host verified objector
with evidence blocks; any other-host, unverified or evidence-free objector does not, and a `Resource.identity` that is given but is not
the local host key does not block. `docker` (daemon id) and `worktree` (path) still need a declared identity that overlaps; without an
established identity, and for unknown kinds, `blocks_local_recovery` stays fail-closed (returns False).

## Handshake

Probe: `HOSTID? <nonce>`. Answer: `HOSTID <ioplatformuuid> <nonce> <docker_daemon_id|none>`.

`ProbeLedger` keeps one outstanding single-use nonce per peer. It rejects an answer with no outstanding probe (replay or unsolicited),
a nonce that is not the one issued to that peer, and a malformed line. A session answers with `answer_probe(text, host, daemon_id)` and
stays silent when it cannot show a verified IOPlatformUUID. Only an accepted answer may set `Peer.host_uuid` and
`Peer.docker_daemon_id`.

Parsing is strict: the identifier patterns use `fullmatch`, so a trailing newline on a field is rejected; surrounding whitespace of the
whole message is stripped before it is split. The daemon token `none` marks "no
daemon" only in canonical lowercase; `NONE`, `None` and similar are rejected as an answer token and as a daemon id.

`ProbeLedger.issue` refuses a nonce that is already outstanding for another peer (and one that is not 8-64 alphanumerics, including one with a trailing newline) with
`ProbeRejected`. `host_identity`, `docker_endpoint_identity` and the other runner callers treat any runner exception, a result of the
wrong shape or non-string stdout as "no answer" (unverified); they never raise.

A nonce is single-use per outstanding probe: once consumed by `verify`, the same value may be issued again, even to another peer (a test
pins this). That is acceptable because the default source is `secrets.token_hex(8)` (64 random bits), so a repeat is not expected, and
a consumed nonce can never verify a second answer.

## Command line

Run by hand with the real `ioreg`/`docker` (tests use fake runners only):

```
python3 tools/campaign/host_coordination.py whoami
python3 tools/campaign/host_coordination.py probe-new --peer PEER
python3 tools/campaign/host_coordination.py route --peers-file peers.json --kind KIND [--resource-id ID]
```

- `whoami`: JSON with the local host identity (`uuid`, `hostname`, `verified`, `key`) and the current docker context's endpoint
  identity (`context`, `endpoint`, `local`, `daemon_id`, `host`), `null` when docker is unavailable.
- `probe-new`: prints a fresh `HOSTID? <nonce>` line to send to the peer. The nonce is not stored: keep it to pass back to `route`.
- `route`: reads a JSON list of `{"name", "nonce", "answer", "resource_ids"}`. `answer` is the peer's `HOSTID ...` reply to the probe
  carrying `nonce`. Host fields come only from an answer accepted for its nonce (a `host_uuid` key in the file is ignored); a missing or
  rejected answer, or a nonce reused by another peer, leaves the peer unverified, with the reason in `rejected_answers`. Output is the
  `route` result as JSON. The origin host is read with the real `ioreg`. A bad peers file (missing, malformed JSON, not a list, a
  non-string or duplicate `name`, `resource_ids` not a list of strings) makes `route` print `route: <reason>` to stderr and exit 2.
- **The CLI does not prove freshness.** `probe-new` stores nothing and `route` takes both `nonce` and `answer` from the peers file, so a
  pre-recorded `HOSTID <uuid> <nonce> ...` line with a matching nonce verifies. `route` trusts the peers file: the operator must have
  collected the answers just now, in reply to probes sent just now. Within one file a nonce may appear for only one peer.

## Acknowledgement

`AckTracker` states: SENT, DELIVERED_UNCONFIRMED, ACKED, OBJECTED, NO_REPLY. A sent message is not a read message. Only an explicit
reply from the addressed peer yields ACKED or OBJECTED; elapsed time yields only NO_REPLY. NO_REPLY is not consent and not proof that a
resource is unused; a late reply may still arrive. ACKED and OBJECTED are final.

## Limits

- Sessions cannot be forced to answer a probe: an unanswered peer stays unverified (NOT_VERIFIED).
- The nonce proves freshness only inside `ProbeLedger` in one process; the CLI `route` cannot (see above). It never proves authenticity. A session can state a false UUID; this module does not defend against a lying session.
- A unix socket forwarded from another machine looks local by scheme; the daemon ID and `proven_local_daemon_ids` are the only check.
- Wiring into tick, stop_gate, lane and the CI campaign test list: NOT_RUN (follow-up).
- Behaviour on a real machine (`ioreg`, `docker`, `docker context show`), including other hosts: NOT_VERIFIED; tests use fake runners only
  and the CLI's real runner has not been exercised by tests.

## Live wiring (`host_guard.py`)

`HostGuard(state_dir)(kind, resource) -> Verdict` is asked before a host-local ACTION. It never assumes: the IOPlatformUUID must be
readable (a hostname never acknowledges); the first verified host and its CPU architecture are pinned in
`<lane home>/host-binding.json` and every later run must match (architecture is a consistency check, never an identity); Docker needs a
local endpoint with a readable daemon id, pinned the same way. Otherwise the verdict is `NOT_ACKNOWLEDGED`, the action is refused and
the refusal is recorded once per distinct reason in `<lane home>/host-guard.jsonl`. Reading and reconciling are never gated.

| Entry point | Gated act | Kind | Refusal |
|---|---|---|---|
| `tick.py` (real run) | lane job registration | `launcher_registry` | not registered, warning, `host` in the JSON |
| `tick.py` | admission check and reclaim (reactive and preventive) | `disk` | skipped, warning |
| `tick.py` | lane runner start | `process` | not started |
| `reclaim.py ... --execute` (every command) | the destructive step | `disk` | exit 3, JSON `NOT_ACKNOWLEDGED` |
| `reclaim.reclaim_once`, `clean_host_caches` | `docker image/builder prune` | `docker` | category `NOT_ACKNOWLEDGED`, never run |
| `reclaim.orphans --execute` | signalling a process id | `process` | results `NOT_ACKNOWLEDGED`, nothing signalled |
| `lane.py run` | starting any job | `process`, then `resource_admission` on every check | exit 74; admission answers REFUSE |
| `dispatch.py sync --apply`, `watchdog --mark` | register jobs, judge local pids | `launcher_registry`, `process` | exit 3 |
| `tick.py` claim recovery, `dispatch.py recover-claims --apply` | judge worker pids, free claims, count failures | `process` | skipped with a warning / exit 3; `recover-claims` without `--apply` only reports |

Not gated: `lane.py add/pause/resume` (operator commands), `stop_gate`'s read-only admission query, taking a task claim (campaign-directory
state, not a host resource; only the RECOVERY of a claim, which judges local pids, is gated). Ports: the only port-keyed act is the orphan reaper's debug-port exclusion list (9333, 9339, 9340, 3333,
9350), which is unchanged; port-keyed acts are covered by the `process` gate. Library functions take a `host_check` parameter (None =
the caller opted out, as in unit tests); the real entry points pass a real `HostGuard`.
