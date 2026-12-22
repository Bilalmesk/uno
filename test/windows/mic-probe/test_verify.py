"""The probe's verdict, tested without a Windows machine or a microphone.

The judge is where a probe goes quietly wrong: it can pass on a build that
recorded nothing, or fail on a build that did everything right. Each case below
is a real answer the page can give, and the ones marked fail are the reasons a
green run would be lying.
"""

import unittest

import mic_probe


class Judge(unittest.TestCase):
    def test_a_recording_with_bytes_is_a_pass(self):
        verdict, detail, code = mic_probe.judge("audio", {
            "audio_inputs": 1, "bytes": 1200, "error": None, "tracks_stopped": True})
        self.assertEqual(verdict, "PASS", detail)

    def test_a_refused_permission_is_not_a_pass(self):
        for error in ("NotAllowedError: Permission denied",
                      "NotFoundError: Requested device not found",
                      "NotReadableError: Could not start audio source"):
            with self.subTest(error=error):
                verdict, detail, code = mic_probe.judge("audio", {
                    "audio_inputs": 1, "bytes": 0, "error": error, "tracks_stopped": False})
                self.assertEqual(verdict, "FAIL", detail)
                self.assertIn(error, detail)
                self.assertIn(code, ("permission_denied", "no_device", "device_unavailable"), detail)

    def test_a_recording_that_delivered_nothing_is_not_a_pass(self):
        verdict, detail, code = mic_probe.judge("audio", {
            "audio_inputs": 1, "bytes": 0, "error": None, "tracks_stopped": True})
        self.assertEqual(verdict, "FAIL", detail)
        self.assertIn("no bytes", detail)

    def test_an_input_that_never_appeared_is_not_a_pass(self):
        verdict, detail, code = mic_probe.judge("audio", {
            "audio_inputs": 0, "bytes": 0, "error": None, "tracks_stopped": False})
        self.assertEqual(verdict, "FAIL", detail)
        self.assertIn("no audio input", detail)

    def test_a_microphone_left_running_is_not_a_pass(self):
        verdict, detail, code = mic_probe.judge("audio", {
            "audio_inputs": 1, "bytes": 900, "error": None, "tracks_stopped": False})
        self.assertEqual(verdict, "FAIL", detail)
        self.assertIn("not released", detail)

    def test_a_page_that_could_not_be_asked_is_not_a_pass(self):
        verdict, detail, code = mic_probe.judge("audio", None)
        self.assertEqual(verdict, "FAIL", detail)

    def test_the_control_passes_only_when_the_build_could_not_record(self):
        verdict, detail, code = mic_probe.judge("no-audio", {
            "audio_inputs": 1, "bytes": 0, "error": "NotAllowedError: Permission denied",
            "tracks_stopped": False})
        self.assertEqual(verdict, "PASS", detail)
        self.assertEqual(code, "permission_denied", detail)

    def test_the_control_fails_if_it_recorded_anyway(self):
        # This is the case that matters: if the control records, the probe cannot
        # tell a build with the policy from one without it.
        verdict, detail, code = mic_probe.judge("no-audio", {
            "audio_inputs": 1, "bytes": 1200, "error": None, "tracks_stopped": True})
        self.assertEqual(verdict, "FAIL", detail)
        self.assertIn("cannot tell the difference", detail)
        self.assertEqual(code, "recorded_anyway", detail)

    def test_the_control_fails_on_a_hang(self):
        verdict, detail, code = mic_probe.judge("no-audio", {
            "audio_inputs": 0, "bytes": 0, "error": None, "tracks_stopped": False})
        self.assertEqual(verdict, "FAIL", detail)
        self.assertIn("hang", detail)
        self.assertEqual(code, "hung", detail)

    def test_the_control_passes_when_the_permission_is_never_answered(self):
        # The page bounds the grant itself, so a build with no handler answers
        # "TimeoutError: the permission was never answered" instead of leaving the
        # probe to time out and call it a harness fault. That answer is a PASS for
        # the control: the build could not record, which is what it must show.
        verdict, detail, code = mic_probe.judge("no-audio", {
            "audio_inputs": 1, "bytes": 0,
            "error": "TimeoutError: the permission was never answered",
            "tracks_stopped": False})
        self.assertEqual(verdict, "PASS", detail)
        self.assertEqual(code, "hung", detail)

    def test_the_mask_hides_the_token_and_keeps_the_evidence(self):
        # A redactor deletes evidence by design, so it is tested against a line
        # that carries both a real token and the fields a diagnosis needs. The
        # first version matched a bare "t=" and hid the debugger port.
        line = ("shell: page: first request /index.html?t=deadbeef12 "
                "shell: probe: asked WebView2 for a loopback debugger: "
                "--remote-debugging-port=55179 --remote-debugging-address=127.0.0.1")
        masked = mic_probe.mask_token(line)
        self.assertNotIn("deadbeef12", masked)
        self.assertIn("?t=<masked>", masked)
        self.assertIn("--remote-debugging-port=55179", masked)
        self.assertIn("/index.html", masked)
        self.assertIn("asked WebView2", masked)


if __name__ == "__main__":
    unittest.main()
