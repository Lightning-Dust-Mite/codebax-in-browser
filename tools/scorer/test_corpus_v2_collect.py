import datetime
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import corpus_v2_collect as cc
from corpus_v2_collect import NetworkLog, RateLimited, collect, extract_config_data, make_downloader, wanted

SHA = "0123456789abcdef0123456789abcdef01234567"
TODAY = datetime.date(2026, 12, 8)


def tarball(dest: Path, members: list[tuple[str, bytes]], symlink: tuple[str, str] | None = None) -> None:
    with tarfile.open(dest, "w:gz") as tf:
        for name, data in members:
            info = tarfile.TarInfo(f"o-r-abc/{name}")
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
        if symlink:
            link = tarfile.TarInfo(f"o-r-abc/{symlink[0]}")
            link.type = tarfile.SYMTYPE
            link.linkname = symlink[1]
            tf.addfile(link)


MEMBERS = [
    ("package.json", b'{"name": "root"}'),
    ("pnpm-workspace.yaml", b"packages: []\n"),
    ("pkg/tsconfig.json", b"{}"),
    ("pkg/src/a.ts", b"export const a = 1;\n"),
    ("package-lock.json", b"{}"),
    ("x-lock.json", b"{}"),
    ("node_modules/z/package.json", b"{}"),
    ("README.md", b"hi"),
]


def fake_curl(payload: Path, codes: list[int] | None = None, calls: list[list[str]] | None = None) -> Any:
    seq = list(codes or [])

    def run(cmd: list[str], **_: Any) -> Any:
        if calls is not None:
            calls.append(cmd)
        code = seq.pop(0) if seq else 200
        out = Path(cmd[cmd.index("-o") + 1])
        out.write_bytes(payload.read_bytes() if code == 200 else b"")
        return SimpleNamespace(stdout=str(code), stderr="", returncode=0 if code == 200 else 22)

    return run


class WantedTest(unittest.TestCase):
    def test_selection_is_data_only(self) -> None:
        self.assertTrue(wanted("package.json"))
        self.assertTrue(wanted("a/pnpm-workspace.yaml"))
        self.assertTrue(wanted("packages/tsconfig/nextjs.json"))
        self.assertFalse(wanted("a/node_modules/x/package.json"))
        self.assertFalse(wanted("package-lock.json"))
        self.assertFalse(wanted("npm-shrinkwrap.json"))
        self.assertFalse(wanted("deno-lock.json"))
        self.assertFalse(wanted("src/a.ts"))


class ExtractTest(unittest.TestCase):
    def test_extracts_only_wanted_regular_files_and_skips_links_and_oversize(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            tb, out = Path(d) / "t.tgz", Path(d) / "out"
            out.mkdir()
            big = ("big.json", b"0" * (cc.MAX_FILE + 1))
            tarball(tb, [*MEMBERS, big], symlink=("evil.json", "/etc/passwd"))
            written, skipped, total = extract_config_data(tb, out)
            self.assertEqual(written, ["package.json", "pkg/tsconfig.json", "pnpm-workspace.yaml"])
            self.assertEqual(skipped, ["big.json"])
            self.assertEqual(total, sum(len(b) for n, b in MEMBERS if n in written))
            self.assertFalse((out / "evil.json").exists())

    def test_case_colliding_names_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            tb, out = Path(d) / "t.tgz", Path(d) / "out"
            out.mkdir()
            tarball(tb, [("a/Package.json", b"{}"), ("a/package.json", b"{}")])
            with self.assertRaises(cc.ConfigDataRejected):
                extract_config_data(tb, out)


class NetworkTest(unittest.TestCase):
    def test_two_consecutive_403_or_429_abort_and_a_success_resets(self) -> None:
        log = NetworkLog(pace_s=0, sleep=lambda _s: None)
        log.record({"http_code": 403})
        log.record({"http_code": 200})
        log.record({"http_code": 429})
        with self.assertRaises(RateLimited):
            log.record({"http_code": 403})

    def test_requests_are_paced_after_the_first(self) -> None:
        slept: list[float] = []
        log = NetworkLog(pace_s=2.0, sleep=slept.append)
        log.pace()
        log.record({"http_code": 200})
        log.pace()
        self.assertEqual(slept, [2.0])

    def test_download_is_tokenless_codeload_and_logged(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            payload = Path(d) / "p.tgz"
            tarball(payload, MEMBERS)
            calls: list[list[str]] = []
            log = NetworkLog(pace_s=0, sleep=lambda _s: None)
            dest = Path(d) / "dest.tgz"
            make_downloader(log, Path(d) / "keep", "tree+config-data", fake_curl(payload, calls=calls))("o/r", SHA, dest)
            cmd = " ".join(calls[0])
            self.assertIn(f"https://codeload.github.com/o/r/tar.gz/{SHA}", cmd)
            self.assertNotIn("Authorization", cmd)
            self.assertNotIn("gh", calls[0][0])
            e = log.entries[0]
            self.assertEqual((e["repo"], e["sha"], e["http_code"], e["bytes"]), ("o/r", SHA, 200, payload.stat().st_size))

    def test_failed_download_raises_and_is_logged(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            log = NetworkLog(pace_s=0, sleep=lambda _s: None)
            with self.assertRaises(RuntimeError):
                make_downloader(log, Path(d) / "keep", "x", fake_curl(Path(d) / "none", codes=[404]))("o/r", SHA, Path(d) / "dest.tgz")
            self.assertEqual(log.entries[0]["http_code"], 404)


class CollectTest(unittest.TestCase):
    def test_uncached_repository_needs_one_download_for_tree_and_config_data(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            payload, cache, keep = Path(d) / "p.tgz", Path(d) / "cache", Path(d) / "keep"
            tarball(payload, MEMBERS)
            log = NetworkLog(pace_s=0, sleep=lambda _s: None)
            res = collect("o/r", SHA, "TypeScript", cache, TODAY, log, keep, fake_curl(payload))
            base = cache / "o__r" / SHA / "TypeScript"
            self.assertEqual(len(log.entries), 1)
            self.assertFalse(res["tree_was_cached"])
            self.assertTrue((base / "tree/pkg/src/a.ts").is_file())
            self.assertTrue((base / "config-data/package.json").is_file())
            self.assertFalse((base / "config-data/package-lock.json").exists())
            rec = json.loads((base / "config-data.record.json").read_text())
            self.assertEqual((rec["files"], rec["package_json"], rec["pnpm_workspace_yaml"]), (3, 1, ["pnpm-workspace.yaml"]))
            self.assertEqual(list(keep.glob("*.tar.gz")), [])
            again = collect("o/r", SHA, "TypeScript", cache, TODAY, log, keep, fake_curl(payload))
            self.assertEqual(len(log.entries), 1)
            self.assertTrue(again["tree_was_cached"])

    def test_cached_tree_without_config_data_downloads_once_for_config_data_only(self) -> None:
        with tempfile.TemporaryDirectory() as d:
            payload, cache, keep = Path(d) / "p.tgz", Path(d) / "cache", Path(d) / "keep"
            tarball(payload, MEMBERS)
            log1 = NetworkLog(pace_s=0, sleep=lambda _s: None)
            collect("o/r", SHA, "TypeScript", cache, TODAY, log1, keep, fake_curl(payload))
            (cache / "o__r" / SHA / "TypeScript" / "config-data.record.json").unlink()
            import shutil

            shutil.rmtree(cache / "o__r" / SHA / "TypeScript" / "config-data")
            log2 = NetworkLog(pace_s=0, sleep=lambda _s: None)
            res = collect("o/r", SHA, "TypeScript", cache, TODAY, log2, keep, fake_curl(payload))
            self.assertTrue(res["tree_was_cached"])
            self.assertEqual([e["purpose"] for e in log2.entries], ["config-data"])


if __name__ == "__main__":
    unittest.main()
