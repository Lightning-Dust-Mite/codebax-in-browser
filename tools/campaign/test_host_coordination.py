"""Tests of host-aware session discovery and resource routing (CIB-57): injected command runners only, synthetic UUIDs and hostnames.
No real ioreg, docker, subprocess or network."""

import contextlib
import io
import json
import os
import tempfile
import unittest
from collections.abc import Sequence

import host_coordination as hc

INTEL = "11111111-AAAA-4AAA-8AAA-111111111111"
M3 = "22222222-BBBB-4BBB-8BBB-222222222222"
DAEMON_LOCAL = "DDDD:1111:AAAA"
DAEMON_M3 = "EEEE:2222:BBBB"


def fake(table: dict[tuple[str, ...], hc.CommandResult]) -> hc.Runner:
    def run(argv: Sequence[str]) -> hc.CommandResult:
        got = table.get(tuple(argv))
        if got is None:
            raise FileNotFoundError(argv[0])
        return got

    return run


def ioreg(uuid: str) -> dict[tuple[str, ...], hc.CommandResult]:
    return {hc.IOREG_ARGV: hc.CommandResult(0, f'  | {{\n    "IOPlatformUUID" = "{uuid}"\n    "model" = "Synthetic1,1"\n  }}\n')}


def docker(context: str, endpoint: str, daemon: str | None) -> dict[tuple[str, ...], hc.CommandResult]:
    t = {("docker", "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"): hc.CommandResult(0, endpoint + "\n")}
    if daemon is not None:
        t[("docker", "--context", context, "info", "--format", "{{.ID}}")] = hc.CommandResult(0, daemon + "\n")
    return t


LOCAL = hc.host_identity(fake(ioreg(INTEL)))
M3_HOST = hc.host_identity(fake(ioreg(M3)))


class HostIdentity(unittest.TestCase):
    def test_ioplatformuuid_is_the_verified_identity(self) -> None:
        self.assertTrue(LOCAL.verified)
        self.assertEqual(LOCAL.key, INTEL.lower())

    def test_hostname_fallback_is_flagged_unverified_and_has_no_key(self) -> None:
        h = hc.host_identity(fake({("hostname",): hc.CommandResult(0, "synthetic-host.local\n")}))
        self.assertFalse(h.verified)
        self.assertIsNone(h.key)
        self.assertEqual(h.hostname, "synthetic-host.local")

    def test_a_garbage_uuid_is_not_accepted(self) -> None:
        h = hc.host_identity(fake({hc.IOREG_ARGV: hc.CommandResult(0, '"IOPlatformUUID" = "not-a-uuid"')}))
        self.assertFalse(h.verified)

    def test_nothing_available_is_unverified(self) -> None:
        h = hc.host_identity(fake({}))
        self.assertFalse(h.verified)
        self.assertIsNone(h.hostname)


class DockerContexts(unittest.TestCase):
    def ep(self, context: str, endpoint: str, daemon: str | None, **kw: object) -> hc.DockerEndpoint:
        return hc.docker_endpoint_identity(context, fake(docker(context, endpoint, daemon)), LOCAL, **kw)  # type: ignore[arg-type]

    def test_default_and_desktop_linux_unix_sockets_are_the_same_host_and_daemon(self) -> None:
        a = self.ep("default", "unix:///var/run/docker.sock", DAEMON_LOCAL)
        b = self.ep("desktop-linux", "unix:///home-less/.docker/run/docker.sock", DAEMON_LOCAL)
        self.assertTrue(a.local and b.local)
        self.assertTrue(hc.same_docker_host(a, b))
        self.assertTrue(hc.same_docker_daemon(a, b))

    def test_different_context_names_can_still_be_different_daemons_on_one_host(self) -> None:
        a = self.ep("default", "unix:///var/run/docker.sock", DAEMON_LOCAL)
        b = self.ep("colima", "unix:///colima.sock", "FFFF:3333:CCCC")
        self.assertTrue(hc.same_docker_host(a, b))
        self.assertFalse(hc.same_docker_daemon(a, b))

    def test_tcp_and_ssh_endpoints_are_another_host_unless_proven(self) -> None:
        for url in ("tcp://203.0.113.9:2376", "ssh://builder@203.0.113.9", "tcp://127.0.0.1:2375"):
            e = self.ep("remote", url, DAEMON_M3)
            self.assertFalse(e.local, url)
            self.assertIsNone(e.host_id, url)
        loc = self.ep("default", "unix:///var/run/docker.sock", DAEMON_LOCAL)
        self.assertFalse(hc.same_docker_host(loc, self.ep("remote", "tcp://203.0.113.9:2376", DAEMON_M3)))

    def test_a_tcp_endpoint_whose_daemon_id_is_proven_local_is_local(self) -> None:
        e = self.ep("tunnel", "tcp://127.0.0.1:2375", DAEMON_LOCAL, proven_local_daemon_ids=frozenset({DAEMON_LOCAL}))
        self.assertTrue(e.local)
        self.assertEqual(e.host_id, LOCAL)

    def test_the_same_context_name_on_two_hosts_is_two_daemons_two_hosts(self) -> None:
        here = self.ep("default", "unix:///var/run/docker.sock", DAEMON_LOCAL)
        there = hc.docker_endpoint_identity("default", fake(docker("default", "unix:///var/run/docker.sock", DAEMON_M3)), M3_HOST)
        self.assertFalse(hc.same_docker_daemon(here, there))
        self.assertFalse(hc.same_docker_host(here, there))

    def test_an_unverified_local_host_gives_no_host_id(self) -> None:
        unverified = hc.HostId(uuid=None, hostname="synthetic", verified=False)
        e = hc.docker_endpoint_identity("default", fake(docker("default", "unix:///var/run/docker.sock", DAEMON_LOCAL)), unverified)
        self.assertTrue(e.local)
        self.assertIsNone(e.host_id)

    def test_an_option_looking_context_name_is_refused_without_running_anything(self) -> None:
        e = hc.docker_endpoint_identity("--host=tcp://x", fake({}), LOCAL)
        self.assertEqual((e.endpoint, e.local, e.daemon_id), (None, False, None))

    def test_a_missing_daemon_leaves_the_id_unknown_and_never_equal(self) -> None:
        a = self.ep("default", "unix:///var/run/docker.sock", None)
        self.assertIsNone(a.daemon_id)
        self.assertFalse(hc.same_docker_daemon(a, a))


class Hardening(unittest.TestCase):
    def test_a_nonce_already_issued_to_another_peer_is_refused(self) -> None:
        led = hc.ProbeLedger(nonce_source=lambda: "aaaaaaaa11111111")
        led.issue("a")
        with self.assertRaisesRegex(hc.ProbeRejected, "another peer"):
            led.issue("b")
        reply = hc.answer_probe(hc.probe_text("aaaaaaaa11111111"), M3_HOST) or ""
        with self.assertRaises(hc.ProbeRejected):
            led.verify("b", reply)  # b was never issued a probe
        self.assertEqual(led.verify("a", reply).nonce, "aaaaaaaa11111111")

    def test_a_nonce_token_with_a_trailing_newline_is_refused(self) -> None:
        led = hc.ProbeLedger(nonce_source=lambda: "aaaaaaaa11111111\n")
        with self.assertRaises(hc.ProbeRejected):
            led.issue("a")

    def test_a_nonce_can_be_reused_after_it_was_consumed_and_a_malformed_nonce_is_refused(self) -> None:
        led = hc.ProbeLedger(nonce_source=lambda: "aaaaaaaa11111111")
        led.verify("a", hc.answer_probe(led.issue("a"), M3_HOST) or "")
        led.issue("b")
        bad = hc.ProbeLedger(nonce_source=lambda: "short")
        with self.assertRaises(hc.ProbeRejected):
            bad.issue("a")

    def test_a_raising_runner_is_an_unverified_identity_not_an_exception(self) -> None:
        for exc in (RuntimeError("boom"), KeyError("k"), TimeoutError(), UnicodeDecodeError("utf-8", b"", 0, 1, "x")):

            def run(argv: Sequence[str], exc: Exception = exc) -> hc.CommandResult:
                raise exc

            self.assertFalse(hc.host_identity(run).verified)
            e = hc.docker_endpoint_identity("default", run, LOCAL)
            self.assertEqual((e.endpoint, e.local, e.daemon_id, e.host_id), (None, False, None, None))

    def test_non_string_stdout_or_a_malformed_result_is_unverified(self) -> None:
        for result in (hc.CommandResult(0, None), hc.CommandResult(0, b"x"), hc.CommandResult("0", "x"), None, 5, ()):  # type: ignore[arg-type]

            def run(argv: Sequence[str], result: object = result) -> hc.CommandResult:
                return result  # type: ignore[return-value]

            h = hc.host_identity(run)
            self.assertFalse(h.verified)
            self.assertIsNone(h.hostname)
            self.assertIsNone(hc.docker_endpoint_identity("default", run, LOCAL).endpoint)


class Anchoring(unittest.TestCase):
    def test_trailing_newline_is_rejected_by_every_pattern(self) -> None:
        self.assertIsNone(hc.UUID_RE.fullmatch(INTEL + "\n"))
        self.assertIsNotNone(hc.UUID_RE.fullmatch(INTEL))
        self.assertEqual(hc.docker_endpoint_identity("default\n", fake({}), LOCAL).endpoint, None)
        self.assertIsNotNone(hc.answer_probe("HOSTID? aaaaaaaa11111111\n", LOCAL))  # surrounding whitespace is stripped, not matched
        self.assertIsNone(hc.answer_probe("HOSTID? aaaaaaaa\n11111111", LOCAL))
        self.assertIsNone(hc.parse_answer(f"HOSTID {M3} aaaaaaaa11111111 DD\nEE"))
        self.assertIsNone(hc.parse_answer(f"HOSTID {M3}\n aaaaaaaa11111111 none"))

    def test_uuid_inside_ioreg_with_trailing_newline_is_not_a_verified_identity(self) -> None:
        h = hc.host_identity(fake({hc.IOREG_ARGV: hc.CommandResult(0, f'"IOPlatformUUID" = "{INTEL}\n"')}))
        self.assertFalse(h.verified)

    def test_a_daemon_id_from_docker_with_an_embedded_newline_is_unknown(self) -> None:
        t = docker("default", "unix:///var/run/docker.sock", "AAAA\nBBBB")
        self.assertIsNone(hc.docker_endpoint_identity("default", fake(t), LOCAL).daemon_id)

    def test_none_is_only_the_canonical_lowercase_marker(self) -> None:
        self.assertIsNone(hc.parse_answer(f"HOSTID {M3} aaaaaaaa11111111 none").docker_daemon_id)  # type: ignore[union-attr]
        for bad in ("NONE", "None", "nOnE"):
            self.assertIsNone(hc.parse_answer(f"HOSTID {M3} aaaaaaaa11111111 {bad}"), bad)
            e = hc.docker_endpoint_identity("default", fake(docker("default", "unix:///x", bad)), LOCAL)
            self.assertIsNone(e.daemon_id, bad)
        e = hc.docker_endpoint_identity("default", fake(docker("default", "unix:///x", "none")), LOCAL)
        self.assertIsNone(e.daemon_id)


class Classification(unittest.TestCase):
    def test_kinds(self) -> None:
        for k in ("disk", "ram", "swap", "process", "worktree", "docker", "resource_admission"):
            self.assertEqual(hc.classify_resource(k), "host-local")
        for k in ("repository", "remote_service", "deployment", "cloud", "shared_infra"):
            self.assertEqual(hc.classify_resource(k), "shared")
        self.assertEqual(hc.classify_resource("mystery"), "unknown")


class Handshake(unittest.TestCase):
    def ledger(self) -> hc.ProbeLedger:
        nonces = iter(["aaaaaaaa11111111", "bbbbbbbb22222222", "cccccccc33333333"])
        return hc.ProbeLedger(nonce_source=lambda: next(nonces))

    def test_roundtrip(self) -> None:
        led = self.ledger()
        probe = led.issue("peer-1")
        self.assertEqual(probe, "HOSTID? aaaaaaaa11111111")
        reply = hc.answer_probe(probe, M3_HOST, DAEMON_M3)
        self.assertEqual(reply, f"HOSTID {M3.lower()} aaaaaaaa11111111 {DAEMON_M3}")
        self.assertEqual(led.verify("peer-1", reply or ""), hc.ProbeAnswer(M3.lower(), "aaaaaaaa11111111", DAEMON_M3))

    def test_no_daemon_is_none(self) -> None:
        led = self.ledger()
        reply = hc.answer_probe(led.issue("p"), LOCAL) or ""
        self.assertTrue(reply.endswith(" none"))
        self.assertIsNone(led.verify("p", reply).docker_daemon_id)

    def test_a_replayed_answer_is_rejected(self) -> None:
        led = self.ledger()
        reply = hc.answer_probe(led.issue("p"), M3_HOST) or ""
        led.verify("p", reply)
        with self.assertRaises(hc.ProbeRejected):
            led.verify("p", reply)

    def test_an_old_answer_replayed_against_a_new_probe_is_a_mismatch(self) -> None:
        led = self.ledger()
        old = hc.answer_probe(led.issue("p"), M3_HOST) or ""
        led.issue("p")
        with self.assertRaisesRegex(hc.ProbeRejected, "mismatch"):
            led.verify("p", old)

    def test_another_peers_answer_is_rejected(self) -> None:
        led = self.ledger()
        a = hc.answer_probe(led.issue("a"), M3_HOST) or ""
        led.issue("b")
        with self.assertRaises(hc.ProbeRejected):
            led.verify("b", a)

    def test_unsolicited_and_malformed_answers_are_rejected(self) -> None:
        led = self.ledger()
        with self.assertRaises(hc.ProbeRejected):
            led.verify("p", f"HOSTID {M3} aaaaaaaa11111111 none")
        led.issue("p")
        for bad in ("", "HOSTID nope aaaaaaaa11111111 none", f"HOSTID {M3} aaaaaaaa11111111", f"HOSTID {M3} aaaaaaaa11111111 a b"):
            with self.assertRaises(hc.ProbeRejected, msg=bad):
                led.verify("p", bad)

    def test_a_session_without_a_verified_host_stays_silent(self) -> None:
        self.assertIsNone(hc.answer_probe("HOSTID? aaaaaaaa11111111", hc.HostId(None, "synthetic", False)))
        self.assertIsNone(hc.answer_probe("HELLO", LOCAL))


def peer(name: str, host: str | None, **kw: object) -> hc.Peer:
    return hc.Peer(name=name, host_uuid=host, **kw)  # type: ignore[arg-type]


class Routing(unittest.TestCase):
    def test_the_aasm_libra_incident_replay(self) -> None:
        """A Docker maintenance request from the Intel host reached AASM and Libra sessions that live on the M3 host."""
        peers = [
            peer("aasm-main", M3, project="aasm", arch="arm64", username="shared-user"),
            peer("libra-main", M3, project="libra", arch="arm64", username="shared-user", docker_daemon_id=DAEMON_M3),
            peer("cbx-lane", INTEL, project="codebax", arch="x86_64", username="shared-user", docker_daemon_id=DAEMON_LOCAL),
        ]
        for kind in ("docker", "disk", "ram", "swap", "process", "worktree"):
            r = hc.route(hc.Request(hc.Resource(kind, DAEMON_LOCAL if kind == "docker" else None), LOCAL), peers)
            self.assertEqual(r.coordinate, ["cbx-lane"], kind)
            self.assertEqual(sorted(r.skip_remote), ["aasm-main", "libra-main"], kind)

    def test_a_remote_peer_named_like_a_local_project_is_still_skipped(self) -> None:
        r = hc.route(hc.Request(hc.Resource("docker", DAEMON_LOCAL), LOCAL), [peer("codebax-in-browser", M3, project="codebax-in-browser")])
        self.assertEqual((r.coordinate, r.skip_remote), ([], ["codebax-in-browser"]))

    def test_arch_username_and_project_are_not_identity(self) -> None:
        a = peer("a", INTEL, arch="x86_64", username="same", project="same")
        b = peer("b", M3, arch="x86_64", username="same", project="same")
        r = hc.route(hc.Request(hc.Resource("disk"), LOCAL), [a, b])
        self.assertEqual((r.coordinate, r.skip_remote), (["a"], ["b"]))

    def test_unverified_peers_are_listed_not_coordinated_and_never_consent(self) -> None:
        r = hc.route(hc.Request(hc.Resource("docker", DAEMON_LOCAL), LOCAL), [peer("ghost", None, project="codebax")])
        self.assertEqual((r.coordinate, r.skip_remote, r.unverified), ([], [], ["ghost"]))
        self.assertIn("not consent", r.reasons["ghost"])

    def test_an_unverified_origin_places_nobody(self) -> None:
        origin = hc.HostId(None, "synthetic", False)
        r = hc.route(hc.Request(hc.Resource("docker", DAEMON_LOCAL), origin), [peer("a", INTEL), peer("b", M3)])
        self.assertEqual((r.coordinate, r.skip_remote, r.unverified), ([], [], ["a", "b"]))

    def test_a_same_host_peer_with_another_daemon_is_unrelated(self) -> None:
        r = hc.route(
            hc.Request(hc.Resource("docker", DAEMON_LOCAL), LOCAL), [peer("colima-user", INTEL, docker_daemon_id="FFFF:3333:CCCC")]
        )
        self.assertEqual((r.coordinate, r.skip_unrelated), ([], ["colima-user"]))

    def test_a_same_host_peer_with_no_declared_daemon_is_coordinated(self) -> None:
        r = hc.route(hc.Request(hc.Resource("docker", DAEMON_LOCAL), LOCAL), [peer("quiet", INTEL)])
        self.assertEqual(r.coordinate, ["quiet"])

    def test_shared_resources_reach_every_host(self) -> None:
        for kind in ("repository", "deployment", "cloud"):
            r = hc.route(hc.Request(hc.Resource(kind, "x"), LOCAL), [peer("a", INTEL), peer("b", M3), peer("c", None)])
            self.assertEqual(r.coordinate, ["a", "b", "c"], kind)

    def test_an_unknown_kind_is_not_broadcast_across_hosts(self) -> None:
        r = hc.route(hc.Request(hc.Resource("mystery"), LOCAL), [peer("a", INTEL), peer("b", M3)])
        self.assertEqual((r.coordinate, r.skip_remote), (["a"], ["b"]))


class Objections(unittest.TestCase):
    docker_res = hc.Resource("docker", DAEMON_LOCAL)

    def test_a_remote_libra_objection_does_not_block_a_local_docker_restart(self) -> None:
        libra = peer("libra", M3, docker_daemon_id=DAEMON_LOCAL)  # even a copied daemon id: the host is another machine
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(libra, "my containers are running"), LOCAL, self.docker_res))
        libra2 = peer("libra", M3, docker_daemon_id=DAEMON_M3)
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(libra2, "my containers are running"), LOCAL, self.docker_res))

    def test_a_same_host_objector_with_the_same_daemon_and_evidence_blocks(self) -> None:
        p = peer("local", INTEL, docker_daemon_id=DAEMON_LOCAL)
        self.assertTrue(hc.blocks_local_recovery(hc.Objection(p, "container abc is mid-migration"), LOCAL, self.docker_res))

    def test_without_evidence_it_does_not_block(self) -> None:
        p = peer("local", INTEL, docker_daemon_id=DAEMON_LOCAL)
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(p, "  "), LOCAL, self.docker_res))

    def test_same_host_different_daemon_does_not_block(self) -> None:
        p = peer("local", INTEL, docker_daemon_id="FFFF:3333:CCCC")
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(p, "mine"), LOCAL, self.docker_res))

    def test_an_unverified_objector_or_unverified_local_host_does_not_block(self) -> None:
        p = peer("ghost", None, docker_daemon_id=DAEMON_LOCAL)
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(p, "mine"), LOCAL, self.docker_res))
        ok = peer("local", INTEL, docker_daemon_id=DAEMON_LOCAL)
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(ok, "mine"), hc.HostId(None, "synthetic", False), self.docker_res))

    def test_an_unestablished_resource_identity_never_blocks(self) -> None:
        p = peer("local", INTEL, docker_daemon_id=DAEMON_LOCAL)
        self.assertFalse(hc.blocks_local_recovery(hc.Objection(p, "mine"), LOCAL, hc.Resource("docker", None)))

    def test_host_derived_kinds_block_for_a_verified_same_host_objector_with_evidence(self) -> None:
        for kind in sorted(hc.HOST_DERIVED_KINDS):
            res = hc.Resource(kind)
            self.assertTrue(hc.blocks_local_recovery(hc.Objection(peer("local", INTEL), "swap in use by job 7"), LOCAL, res), kind)
            self.assertTrue(
                hc.blocks_local_recovery(hc.Objection(peer("local", INTEL.lower()), "x"), LOCAL, hc.Resource(kind, INTEL)), kind
            )

    def test_host_derived_kinds_do_not_block_for_other_unverified_or_evidence_free_objectors(self) -> None:
        for kind in sorted(hc.HOST_DERIVED_KINDS):
            res = hc.Resource(kind)
            self.assertFalse(hc.blocks_local_recovery(hc.Objection(peer("remote", M3), "mine"), LOCAL, res), kind)
            self.assertFalse(hc.blocks_local_recovery(hc.Objection(peer("ghost", None), "mine"), LOCAL, res), kind)
            self.assertFalse(hc.blocks_local_recovery(hc.Objection(peer("local", INTEL), " "), LOCAL, res), kind)
            self.assertFalse(hc.blocks_local_recovery(hc.Objection(peer("local", INTEL), "mine"), hc.HostId(None, "h", False), res), kind)
            self.assertFalse(hc.blocks_local_recovery(hc.Objection(peer("local", INTEL), "mine"), LOCAL, hc.Resource(kind, M3)), kind)

    def test_worktree_and_unknown_kinds_without_identity_still_fail_closed(self) -> None:
        for kind in ("worktree", "mystery"):
            self.assertFalse(hc.blocks_local_recovery(hc.Objection(peer("local", INTEL), "mine"), LOCAL, hc.Resource(kind)), kind)

    def test_a_remote_objection_on_a_genuinely_shared_resource_still_blocks(self) -> None:
        p = peer("remote", M3, resource_ids=frozenset({"org/repo"}))
        self.assertTrue(hc.blocks_local_recovery(hc.Objection(p, "release branch is frozen"), LOCAL, hc.Resource("repository", "org/repo")))


class Acknowledgement(unittest.TestCase):
    def setUp(self) -> None:
        self.t = hc.AckTracker()
        self.t.send("m1", "p", now=0.0, timeout_s=60.0)

    def test_send_then_delivery_is_not_an_ack(self) -> None:
        self.assertEqual(self.t.state("m1", "p"), hc.SENT)
        self.assertTrue(self.t.delivered("m1", "p"))
        self.assertEqual(self.t.state("m1", "p"), hc.DELIVERED_UNCONFIRMED)
        self.assertFalse(self.t.consent("m1", "p"))

    def test_silence_becomes_no_reply_never_acked_or_consent(self) -> None:
        self.t.delivered("m1", "p")
        self.assertEqual(self.t.expire(59.9), [])
        self.assertEqual(self.t.expire(60.0), [("m1", "p")])
        self.assertEqual(self.t.state("m1", "p"), hc.NO_REPLY)
        self.assertFalse(self.t.consent("m1", "p"))
        self.assertEqual(self.t.expire(10_000.0), [])
        self.assertEqual(self.t.state("m1", "p"), hc.NO_REPLY)

    def test_an_explicit_ack_is_consent(self) -> None:
        self.assertTrue(self.t.ack("m1", "p"))
        self.assertTrue(self.t.consent("m1", "p"))

    def test_a_late_reply_after_no_reply_is_accepted(self) -> None:
        self.t.expire(61.0)
        self.assertTrue(self.t.object("m1", "p"))
        self.assertEqual(self.t.state("m1", "p"), hc.OBJECTED)
        self.assertFalse(self.t.consent("m1", "p"))

    def test_terminal_states_do_not_move(self) -> None:
        self.t.ack("m1", "p")
        self.assertFalse(self.t.object("m1", "p"))
        self.assertFalse(self.t.delivered("m1", "p"))
        self.assertEqual(self.t.expire(1e9), [])
        self.assertEqual(self.t.state("m1", "p"), hc.ACKED)

    def test_a_reply_from_an_unaddressed_peer_or_unknown_message_does_nothing(self) -> None:
        self.assertFalse(self.t.ack("m1", "other"))
        self.assertFalse(self.t.ack("nope", "p"))
        self.assertEqual(self.t.state("m1", "p"), hc.SENT)
        self.assertIsNone(self.t.state("m1", "other"))


class Cli(unittest.TestCase):
    def run_cli(self, argv: list[str], table: dict[tuple[str, ...], hc.CommandResult] | None = None) -> tuple[int, str]:
        out = io.StringIO()
        code = hc.main(argv, runner=fake(table or {}), out=out)
        return code, out.getvalue()

    def test_whoami_prints_host_and_docker_context_as_json(self) -> None:
        table = {
            **ioreg(INTEL),
            **docker("desk", "unix:///x.sock", DAEMON_LOCAL),
            ("docker", "context", "show"): hc.CommandResult(0, "desk\n"),
        }
        code, text = self.run_cli(["whoami"], table)
        data = json.loads(text)
        self.assertEqual(code, 0)
        self.assertEqual(data["host"]["key"], INTEL.lower())
        self.assertEqual((data["docker"]["context"], data["docker"]["local"], data["docker"]["daemon_id"]), ("desk", True, DAEMON_LOCAL))
        self.assertEqual(data["docker"]["host"]["key"], INTEL.lower())

    def test_whoami_with_nothing_available_is_unverified_and_still_succeeds(self) -> None:
        code, text = self.run_cli(["whoami"])
        data = json.loads(text)
        self.assertEqual(code, 0)
        self.assertEqual((data["host"]["verified"], data["host"]["key"], data["docker"]), (False, None, None))

    def peers_file(self, entries: object) -> str:
        fd, path = tempfile.mkstemp(suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(entries, fh)
        self.addCleanup(os.unlink, path)
        return path

    def answer(self, host: hc.HostId, nonce: str, daemon: str | None = None) -> str:
        return hc.answer_probe(hc.probe_text(nonce), host, daemon) or ""

    def test_route_uses_only_verified_answers(self) -> None:
        entries = [
            {"name": "here", "nonce": "aaaaaaaa11111111", "answer": self.answer(LOCAL, "aaaaaaaa11111111")},
            {"name": "there", "nonce": "bbbbbbbb22222222", "answer": self.answer(M3_HOST, "bbbbbbbb22222222")},
            {"name": "liar", "host_uuid": INTEL, "docker_daemon_id": DAEMON_LOCAL},  # undeclared by answer: ignored
            {"name": "stale", "nonce": "cccccccc33333333", "answer": self.answer(LOCAL, "dddddddd44444444")},
        ]
        code, text = self.run_cli(["route", "--peers-file", self.peers_file(entries), "--kind", "disk"], ioreg(INTEL))
        data = json.loads(text)
        self.assertEqual(code, 0)
        self.assertEqual(data["route"]["coordinate"], ["here"])
        self.assertEqual(data["route"]["skip_remote"], ["there"])
        self.assertEqual(data["route"]["unverified"], ["liar", "stale"])
        self.assertEqual(list(data["rejected_answers"]), ["stale"])

    def test_route_rejects_a_nonce_shared_between_peers_and_honours_resource_id(self) -> None:
        a = self.answer(LOCAL, "aaaaaaaa11111111", DAEMON_LOCAL)
        entries = [
            {"name": "a", "nonce": "aaaaaaaa11111111", "answer": a},
            {"name": "b", "nonce": "aaaaaaaa11111111", "answer": a},
        ]
        _, text = self.run_cli(
            ["route", "--peers-file", self.peers_file(entries), "--kind", "docker", "--resource-id", DAEMON_LOCAL], ioreg(INTEL)
        )
        data = json.loads(text)
        self.assertEqual((data["route"]["coordinate"], data["route"]["unverified"]), (["a"], ["b"]))
        self.assertIn("another peer", data["rejected_answers"]["b"])
        other = self.answer(LOCAL, "aaaaaaaa11111111", "FFFF:3333:CCCC")
        entries = [{"name": "c", "nonce": "aaaaaaaa11111111", "answer": other}]
        _, text = self.run_cli(
            ["route", "--peers-file", self.peers_file(entries), "--kind", "docker", "--resource-id", DAEMON_LOCAL], ioreg(INTEL)
        )
        self.assertEqual(json.loads(text)["route"]["skip_unrelated"], ["c"])

    def test_route_with_an_unverified_origin_places_nobody(self) -> None:
        entries = [{"name": "a", "nonce": "aaaaaaaa11111111", "answer": self.answer(LOCAL, "aaaaaaaa11111111")}]
        _, text = self.run_cli(["route", "--peers-file", self.peers_file(entries), "--kind", "disk"])
        self.assertEqual(json.loads(text)["route"]["unverified"], ["a"])

    def test_route_rejects_a_bad_peers_file_with_exit_2_and_a_message(self) -> None:
        good = {"name": "a"}
        cases: dict[str, object] = {
            "not a list": {"name": "a"},
            "entry not object": ["a"],
            "name null": [{"name": None}],
            "name not string": [{"name": 5}],
            "name missing": [{}],
            "duplicate": [good, good],
            "resource_ids null": [{"name": "a", "resource_ids": None}],
            "resource_ids string": [{"name": "a", "resource_ids": "abc"}],
            "resource_ids non-string item": [{"name": "a", "resource_ids": [1]}],
        }
        for label, entries in cases.items():
            self.assert_exit_2(self.peers_file(entries), label)

    def assert_exit_2(self, path: str, label: str) -> None:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code, _ = self.run_cli(["route", "--peers-file", path, "--kind", "disk"])
        self.assertEqual(code, 2, label)
        self.assertTrue(err.getvalue().startswith("route: "), label)

    def test_route_rejects_malformed_json_and_a_missing_file(self) -> None:
        fd, path = tempfile.mkstemp(suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        self.addCleanup(os.unlink, path)
        self.assert_exit_2(path, "malformed json")
        self.assert_exit_2(path + ".missing", "missing file")

    def test_probe_new_prints_a_fresh_probe_line_each_time(self) -> None:
        _, one = self.run_cli(["probe-new", "--peer", "p"])
        _, two = self.run_cli(["probe-new", "--peer", "p"])
        for line in (one, two):
            self.assertTrue(line.endswith("\n"))
            self.assertIsNotNone(hc.answer_probe(line, LOCAL))
        self.assertNotEqual(one, two)


if __name__ == "__main__":
    unittest.main()
