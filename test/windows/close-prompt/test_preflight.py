"""The start-up process check must survive a slow runner and still fail closed.

Each test drives check() with a stand-in for subprocess.run, so nothing here
launches PowerShell and the whole file runs on Linux.
"""
import subprocess
import unittest

from preflight import check


class Completed:
    def __init__(self, returncode):
        self.returncode = returncode


class Stub:
    """Records every attempt and replays the outcomes it was given."""

    def __init__(self, *outcomes):
        self.outcomes = list(outcomes)
        self.timeouts = []

    def __call__(self, timeout):
        self.timeouts.append(timeout)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


class Preflight(unittest.TestCase):
    def test_a_check_that_answers_is_used_once(self):
        run = Stub(Completed(0))
        self.assertEqual(check(run, sleep=lambda seconds: None).returncode, 0)
        self.assertEqual(len(run.timeouts), 1)

    def test_a_slow_runner_is_retried_before_refusing(self):
        run = Stub(subprocess.TimeoutExpired("powershell", 8), Completed(0))
        self.assertEqual(check(run, sleep=lambda seconds: None).returncode, 0)
        self.assertEqual(len(run.timeouts), 2)

    def test_an_existing_uno_process_is_not_retried(self):
        # Exit 19 is the check's own "another Uno is running". Retrying it
        # would delay a refusal that is already correct.
        run = Stub(Completed(19))
        self.assertEqual(check(run, sleep=lambda seconds: None).returncode, 19)
        self.assertEqual(len(run.timeouts), 1)

    def test_a_process_that_survives_a_slow_first_attempt_is_still_refused(self):
        # A slow launch is tolerated, but a process that really is still there
        # once the check answers must end the probe, not be retried away.
        run = Stub(subprocess.TimeoutExpired("powershell", 8), Completed(19))
        self.assertEqual(check(run, sleep=lambda seconds: None).returncode, 19)
        self.assertEqual(len(run.timeouts), 2)

    def test_two_slow_attempts_still_leave_room_to_succeed(self):
        run = Stub(subprocess.TimeoutExpired("powershell", 8),
                   subprocess.TimeoutExpired("powershell", 8), Completed(0))
        self.assertEqual(check(run, sleep=lambda seconds: None).returncode, 0)
        self.assertEqual(len(run.timeouts), 3)

    def test_a_broken_launch_is_not_retried(self):
        # Only a check that did not answer is retried. A launch that cannot
        # start PowerShell at all is a broken session, not a slow runner.
        run = Stub(OSError("powershell not found"))
        with self.assertRaises(OSError):
            check(run, sleep=lambda seconds: None)
        self.assertEqual(len(run.timeouts), 1)

    def test_exhausting_the_attempts_fails_closed_with_a_message(self):
        run = Stub(*[subprocess.TimeoutExpired("powershell", 8)] * 3)
        with self.assertRaises(AssertionError) as caught:
            check(run, sleep=lambda seconds: None)
        message = str(caught.exception)
        self.assertIn("did not answer", message)
        self.assertIn("3 attempts", message)
        self.assertIn("8s", message)
        self.assertEqual(len(run.timeouts), 3)

    def test_the_pause_between_attempts_is_observed(self):
        slept = []
        run = Stub(subprocess.TimeoutExpired("powershell", 8), Completed(0))
        check(run, sleep=slept.append)
        self.assertEqual(slept, [1.0])

    def test_every_attempt_gets_the_same_bounded_timeout(self):
        run = Stub(*[subprocess.TimeoutExpired("powershell", 8)] * 3)
        with self.assertRaises(AssertionError):
            check(run, sleep=lambda seconds: None)
        self.assertEqual(run.timeouts, [8.0, 8.0, 8.0])


if __name__ == "__main__":
    unittest.main()
