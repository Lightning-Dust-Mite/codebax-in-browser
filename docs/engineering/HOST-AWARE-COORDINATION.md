# Host-aware session discovery and resource routing (CIB-57)

Status: module and tests PASS locally; wiring into live campaign scripts NOT_RUN (follow-up). Code: `tools/campaign/host_coordination.py`.
Tests: `tools/campaign/test_host_coordination.py`.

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

## Handshake

Probe: `HOSTID? <nonce>`. Answer: `HOSTID <ioplatformuuid> <nonce> <docker_daemon_id|none>`.

`ProbeLedger` keeps one outstanding single-use nonce per peer. It rejects an answer with no outstanding probe (replay or unsolicited),
a nonce that is not the one issued to that peer, and a malformed line. A session answers with `answer_probe(text, host, daemon_id)` and
stays silent when it cannot show a verified IOPlatformUUID. Only an accepted answer may set `Peer.host_uuid` and
`Peer.docker_daemon_id`.

## Acknowledgement

`AckTracker` states: SENT, DELIVERED_UNCONFIRMED, ACKED, OBJECTED, NO_REPLY. A sent message is not a read message. Only an explicit
reply from the addressed peer yields ACKED or OBJECTED; elapsed time yields only NO_REPLY. NO_REPLY is not consent and not proof that a
resource is unused; a late reply may still arrive. ACKED and OBJECTED are final.

## Limits

- Sessions cannot be forced to answer a probe: an unanswered peer stays unverified (NOT_VERIFIED).
- The nonce proves freshness, not authenticity. A session can state a false UUID; this module does not defend against a lying session.
- A unix socket forwarded from another machine looks local by scheme; the daemon ID and `proven_local_daemon_ids` are the only check.
- Wiring into tick, stop_gate, lane and the CI campaign test list: NOT_RUN (follow-up).
- Behaviour on a real machine (`ioreg`, `docker`): NOT_VERIFIED; tests use fake runners only.
