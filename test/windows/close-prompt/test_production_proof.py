"""The integrated job may claim proof only for the shell packaging consumes.

The cases run on a probe build; what ships is a different binary from the same
source. The proof has to name both and refuse to confuse them."""
import json
import tempfile
import unittest
from pathlib import Path

from production_proof import check_proof
from verify import EXPECTED_CASES, sha


class ProductionProof(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.proof = root / "close-results.json"
        self.shell = root / "uno-shell.exe"
        self.shell.write_bytes(b"synthetic production shell artifact")
        self.executed = root / "probe-shell.exe"
        self.executed.write_bytes(b"synthetic probe build the cases ran on")
        self.lockfile = root / "Cargo.lock"
        self.lockfile.write_text("name = \"uno-shell\"\n", encoding="utf-8")
        self.base_source = "a" * 40
        self.candidate_source = "b" * 40
        self.result = {
            "baseline_source": self.base_source,
            "candidate_source": self.candidate_source,
            "baseline_exe_sha256": "a" * 64,
            "candidate_exe_sha256": sha(self.executed),
            "synthetic_core_sha256": "b" * 64,
            "cases": {case: "PASS" for case in EXPECTED_CASES},
        }

    def finish(self):
        self.proof.write_text(json.dumps(self.result), encoding="utf-8")
        return self.verify()

    def verify(self):
        return check_proof(self.proof, self.shell, self.executed, self.lockfile,
                           self.base_source, self.candidate_source)

    def test_all_native_cases_and_both_digests(self):
        summary = self.finish()
        self.assertEqual(summary["executed"], sha(self.executed))
        self.assertEqual(summary["shipped"], sha(self.shell))
        self.assertEqual(summary["lockfile"], sha(self.lockfile))

    def test_the_binary_that_ran_must_be_the_one_the_proof_names(self):
        self.executed.write_bytes(b"a different build of the same sources")
        with self.assertRaisesRegex(ValueError, "does not match the shell the cases ran on"):
            self.finish()

    def test_the_shipped_artifact_cannot_be_the_probe_build(self):
        self.shell.write_bytes(self.executed.read_bytes())
        with self.assertRaisesRegex(ValueError, "cannot be true"):
            self.finish()

    def test_absent_or_skipped_proof_fails(self):
        with self.assertRaises(FileNotFoundError):
            self.verify()
        self.result["cases"] = {}
        with self.assertRaisesRegex(ValueError, "case set"):
            self.finish()

    def test_source_mismatch_fails_for_either_side(self):
        for key, original in (("candidate_source", self.candidate_source), ("baseline_source", self.base_source)):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "source revisions"):
                self.result[key] = "d" * 40
                self.finish()
            self.result[key] = original

    def test_each_case_must_really_pass(self):
        for outcome in ("FAIL: timed out", "SKIP", True):
            with self.subTest(outcome=outcome), self.assertRaisesRegex(ValueError, "did not pass"):
                self.result["cases"][EXPECTED_CASES[0]] = outcome
                self.finish()

    def test_renaming_a_case_does_not_pass_with_same_count(self):
        del self.result["cases"][EXPECTED_CASES[0]]
        self.result["cases"]["a case not in the required suite"] = "PASS"
        with self.assertRaisesRegex(ValueError, "case set"):
            self.finish()

    def test_duplicate_case_fails_even_with_a_passing_last_value(self):
        encoded = json.dumps(self.result)
        key = json.dumps(EXPECTED_CASES[0])
        encoded = encoded.replace(f'{key}: "PASS"', f'{key}: "SKIP", {key}: "PASS"', 1)
        self.proof.write_text(encoded, encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "duplicate field"):
            self.verify()

    def test_production_artifact_cannot_be_the_baseline(self):
        self.result["baseline_exe_sha256"] = sha(self.shell)
        with self.assertRaisesRegex(ValueError, "distinct executable digests"):
            self.finish()

    def test_hash_fields_and_proof_bytes_must_be_valid(self):
        self.result["synthetic_core_sha256"] = "debug fixture"
        with self.assertRaisesRegex(ValueError, "invalid executable digest"):
            self.finish()
        self.proof.write_bytes(b" " * (64 * 1024 + 1))
        with self.assertRaisesRegex(ValueError, "size limit"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
