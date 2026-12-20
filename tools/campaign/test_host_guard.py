"""Tests of host_guard (CIB-57): a fake runner and a temporary state directory. No real ioreg, docker or network."""

import json
import tempfile
import unittest
from collections.abc import Callable, Sequence
from pathlib import Path

import host_coordination as hc
import host_guard

UUID_A = "11111111-1111-4111-8111-111111111111"
UUID_B = "22222222-2222-4222-8222-222222222222"
OK = hc.CommandResult


def ioreg(uuid: str) -> dict[tuple[str, ...], hc.CommandResult]:
    return {hc.IOREG_ARGV: OK(0, f'    "IOPlatformUUID" = "{uuid}"\n')}


def docker(context: str, endpoint: str, daemon: str | None) -> dict[tuple[str, ...], hc.CommandResult]:
    out = {
        ("docker", "context", "show"): OK(0, context + "\n"),
        ("docker", "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"): OK(0, endpoint + "\n"),
    }
    if daemon is not None:
        out[("docker", "--context", context, "info", "--format", "{{.ID}}")] = OK(0, daemon + "\n")
    return out


def runner(answers: dict[tuple[str, ...], hc.CommandResult]) -> hc.Runner:
    def run(argv: Sequence[str]) -> hc.CommandResult:
        if tuple(argv) == host_guard.UNAME_ARGV:
            return OK(0, "x86_64\n")
        try:
            return answers[tuple(argv)]
        except KeyError:
            return OK(1, "")

    return run


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.home = Path(self._tmp.name) / "lane"

    def guard(
        self, answers: dict[tuple[str, ...], hc.CommandResult], arch: Callable[[], str] | None = None, bind: bool = True
    ) -> host_guard.HostGuard:
        return host_guard.HostGuard(self.home, runner=runner(answers), now=lambda: 100.0, arch=arch, bind=bind)

    def log(self) -> list[dict[str, object]]:
        path = self.home / host_guard.LOG_FILE
        return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []


class HostIdentity(Base):
    def test_a_verified_host_is_pinned_on_first_use_and_matches_afterwards(self) -> None:
        g = self.guard(ioreg(UUID_A))
        first = g("disk")
        self.assertEqual((first.ok, first.status, first.host_key, first.arch), (True, "ACKNOWLEDGED", UUID_A, "x86_64"))
        pin = json.loads((self.home / host_guard.BINDING_FILE).read_text(encoding="utf-8"))
        self.assertEqual((pin["uuid"], pin["arch"]), (UUID_A, "x86_64"))
        self.assertTrue(g("process").ok)

    def test_another_machine_with_the_same_state_directory_is_not_acknowledged(self) -> None:
        self.guard(ioreg(UUID_A))("disk")
        v = self.guard(ioreg(UUID_B))("disk")
        self.assertEqual((v.ok, v.status), (False, "NOT_ACKNOWLEDGED"))
        self.assertIn("host mismatch", v.reason)

    def test_the_same_host_reporting_another_architecture_is_not_acknowledged(self) -> None:
        self.guard(ioreg(UUID_A))("disk")
        v = self.guard(ioreg(UUID_A), arch=lambda: "arm64")("disk")
        self.assertFalse(v.ok)
        self.assertIn("architecture mismatch", v.reason)

    def test_an_unreadable_uuid_never_acknowledges_even_with_a_hostname(self) -> None:
        cases: list[dict[tuple[str, ...], hc.CommandResult]] = [
            {},
            {hc.IOREG_ARGV: OK(0, "garbage"), hc.HOSTNAME_ARGV: OK(0, "mac\n")},
            {hc.IOREG_ARGV: OK(1, "")},
        ]
        for answers in cases:
            with self.subTest(answers=answers):
                v = self.guard(answers)("disk")
                self.assertEqual((v.ok, v.host_key), (False, None))
                self.assertIn("unverified", v.reason)
        self.assertFalse((self.home / host_guard.BINDING_FILE).exists())  # nothing is pinned from an unverified answer

    def test_a_runner_that_raises_is_a_refusal_not_a_crash(self) -> None:
        def boom(argv: Sequence[str]) -> hc.CommandResult:
            raise OSError("no ioreg")

        self.assertFalse(host_guard.HostGuard(self.home, runner=boom)("disk").ok)

    def test_a_dry_run_guard_pins_nothing(self) -> None:
        self.assertTrue(self.guard(ioreg(UUID_A), bind=False)("disk").ok)
        self.assertFalse((self.home / host_guard.BINDING_FILE).exists())

    def test_a_shared_resource_is_not_decided_by_host_identity(self) -> None:
        v = self.guard(ioreg(UUID_A))("repository")
        self.assertFalse(v.ok)
        self.assertIn("shared", v.reason)


class DockerIdentity(Base):
    def test_a_local_socket_with_a_readable_daemon_id_is_pinned_and_a_different_daemon_refused(self) -> None:
        a = {**ioreg(UUID_A), **docker("desktop-linux", "unix:///var/run/docker.sock", "DAEMON-1")}
        self.assertTrue(self.guard(a)("docker").ok)
        pin = json.loads((self.home / host_guard.BINDING_FILE).read_text(encoding="utf-8"))
        self.assertEqual(pin["resources"], {"docker": "DAEMON-1"})
        b = {**ioreg(UUID_A), **docker("desktop-linux", "unix:///var/run/docker.sock", "DAEMON-2")}
        v = self.guard(b)("docker")
        self.assertFalse(v.ok)
        self.assertIn("daemon mismatch", v.reason)

    def test_remote_endpoint_missing_context_and_unreadable_daemon_are_refused(self) -> None:
        for name, extra in {
            "remote": docker("remote", "tcp://10.0.0.2:2375", "D-9"),
            "no context": {},
            "no daemon id": docker("default", "unix:///var/run/docker.sock", None),
        }.items():
            with self.subTest(name):
                self.assertFalse(self.guard({**ioreg(UUID_A), **extra})("docker").ok)


class Recording(Base):
    def test_a_refusal_is_recorded_once_per_distinct_reason(self) -> None:
        g = self.guard({})
        for _ in range(3):
            g("disk")
        self.assertEqual(len(self.log()), 1)
        self.assertEqual((self.log()[0]["status"], self.log()[0]["kind"]), ("NOT_ACKNOWLEDGED", "disk"))
        g("process")  # a different kind is a distinct fact
        self.guard(ioreg(UUID_A))("disk")  # recovery is a change too
        self.assertEqual([r["status"] for r in self.log()], ["NOT_ACKNOWLEDGED", "NOT_ACKNOWLEDGED", "ACKNOWLEDGED"])


class GuardedAdmission(Base):
    def test_a_refusing_guard_turns_every_answer_into_a_refuse_and_never_asks_the_checker(self) -> None:
        asked: list[str] = []

        def admit(weight: str) -> tuple[str, str]:
            asked.append(weight)
            return "ADMIT", "ADMIT heavy"

        blocked = host_guard.guarded_admission(admit, self.guard({}))
        verdict, detail = blocked("heavy")
        self.assertEqual((verdict, asked), ("REFUSE", []))
        self.assertIn("NOT_ACKNOWLEDGED", detail)
        passed = host_guard.guarded_admission(admit, self.guard(ioreg(UUID_A)))
        self.assertEqual((passed("heavy"), asked), (("ADMIT", "ADMIT heavy"), ["heavy"]))


if __name__ == "__main__":
    unittest.main()
