import json
import os
import tempfile
import unittest

import check_version_policy as c

GATE = os.path.expanduser(c.GATE_DEFAULT)
GOOD = {"schema": 1, "repos": {c.REPO: {"branches": [{"branch": b, "version": v} for b, v in c.EXPECTED.items()],
                                         "future_head_prefixes": []}}}


class Compare(unittest.TestCase):
    def test_approved_set_is_accepted(self):
        self.assertEqual(c.compare(set(c.EXPECTED)), [])

    def test_missing_branch_is_reported(self):
        self.assertIn("version branch mvp-3.0 is not registered", c.compare(set(c.EXPECTED) - {"mvp-3.0"}))

    def test_default_branch_is_never_acceptable(self):
        self.assertTrue(any("main" in p for p in c.compare(set(c.EXPECTED) | {"main"})))

    def test_unapproved_extra_branch_is_reported(self):
        self.assertTrue(any("mvp-1.2" in p for p in c.compare(set(c.EXPECTED) | {"mvp-1.2"})))


@unittest.skipUnless(os.path.isfile(GATE), "gate loader not installed here: SKIPPED, not PASS")
class AgainstTheRealGateLoader(unittest.TestCase):
    def write(self, obj, mode=0o600, dirmode=0o700):
        d = tempfile.mkdtemp()
        os.chmod(d, dirmode)
        p = os.path.join(d, "version-branches.json")
        with open(p, "w") as f:
            json.dump(obj, f)
        os.chmod(p, mode)
        return d, p

    def run_check(self, d, p):
        return c.check(p, GATE, root=d)

    def test_complete_policy_passes(self):
        d, p = self.write(GOOD)
        self.assertEqual(self.run_check(d, p)[0], 0)

    def test_missing_file_fails_closed(self):
        d = tempfile.mkdtemp()
        os.chmod(d, 0o700)
        code, problems = self.run_check(d, os.path.join(d, "version-branches.json"))
        self.assertEqual(code, 1)
        self.assertIn("missing", problems[0])

    def test_repo_absent_from_policy_fails(self):
        d, p = self.write({"schema": 1, "repos": {"Other/Repo": {"branches": [{"branch": "mvp-1.0", "version": "1.0"}]}}})
        self.assertEqual(self.run_check(d, p)[0], 1)

    def test_group_writable_file_is_refused_by_the_gate_rules(self):
        d, p = self.write(GOOD, mode=0o660)
        self.assertEqual(self.run_check(d, p)[0], 1)

    def test_loader_refuses_main_as_a_version_branch(self):
        bad = json.loads(json.dumps(GOOD))
        bad["repos"][c.REPO]["branches"].append({"branch": "main", "version": "9.9"})
        d, p = self.write(bad)
        self.assertEqual(self.run_check(d, p)[0], 1)

    def test_incomplete_policy_names_the_missing_branch(self):
        part = json.loads(json.dumps(GOOD))
        part["repos"][c.REPO]["branches"] = part["repos"][c.REPO]["branches"][:2]
        d, p = self.write(part)
        code, problems = self.run_check(d, p)
        self.assertEqual(code, 1)
        self.assertTrue(any("mvp-2.0" in x for x in problems))


class MissingGate(unittest.TestCase):
    def test_no_gate_is_not_verified_not_pass(self):
        self.assertEqual(c.check("/nonexistent/policy.json", "/nonexistent/gate.py")[0], 2)


if __name__ == "__main__":
    unittest.main()
