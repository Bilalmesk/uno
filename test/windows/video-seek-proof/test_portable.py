"""Portable controls for the Windows proof's evidence rules and clip gates.
These tests do not emulate UIA or replace the separately required Windows run.
"""
import concurrent.futures
import unittest
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request
import threading

from seek_probe import ClipServer, provider_verdict


class ProviderVerdictTest(unittest.TestCase):
    text = "0:01 of 0:02"

    def snapshot(self, **values):
        return {
            "focusedOwnedSlider": True,
            "finalFocusStatus": "same-focused-owned-slider",
            "uiaValueStatus": "present",
            "uiaValue": self.text,
            "uiaLegacyValueStatus": "not-registered",
            **values,
        }

    def test_real_uia_value_positive(self):
        self.assertEqual(provider_verdict(self.snapshot(), self.text),
                         (True, "uia-proven-text", ["uiaValue"]))

    def test_real_legacy_value_positive(self):
        s = self.snapshot(uiaValueStatus="unsupported", uiaValue=None,
                          uiaLegacyValueStatus="present", uiaLegacyValue=self.text)
        self.assertEqual(provider_verdict(s, self.text),
                         (True, "uia-proven-text", ["uiaLegacyValue"]))

    def test_msaa_dom_cdp_and_numeric_range_do_not_prove_uia(self):
        s = self.snapshot(uiaValue="1.01", msaaValue=self.text,
                          rangeValue=1.01, dom=self.text, cdp=self.text)
        self.assertEqual(provider_verdict(s, self.text),
                         (False, "unverified-helper-limitation", []))

    def test_readable_numeric_or_unsupported_paths_are_not_text(self):
        s = self.snapshot(uiaValue="1.01", uiaLegacyValueStatus="unsupported")
        self.assertEqual(provider_verdict(s, self.text),
                         (False, "uia-text-not-observed", []))

    def test_unregistered_property_is_not_provider_absence(self):
        s = self.snapshot(uiaValueStatus="unsupported", uiaValue=None)
        self.assertEqual(provider_verdict(s, self.text),
                         (False, "unverified-helper-limitation", []))

    def test_helper_exception_is_not_provider_absence(self):
        s = self.snapshot(uiaValueStatus="helper-error", uiaValue=None,
                          uiaLegacyValueStatus="unsupported")
        self.assertEqual(provider_verdict(s, self.text),
                         (False, "unverified-helper-limitation", []))

    def test_negative_must_have_a_proven_positive_path(self):
        s = self.snapshot(uiaValue="1.01")
        self.assertEqual(provider_verdict(s, self.text, negative_fields=[]),
                         (False, "unverified-negative-helper-limitation", []))

    def test_negative_requires_previously_proven_path_to_be_readable(self):
        s = self.snapshot(uiaValueStatus="helper-error", uiaValue=None)
        self.assertEqual(provider_verdict(s, self.text, negative_fields=["uiaValue"]),
                         (False, "unverified-negative-helper-limitation", []))

    def test_negative_rejects_stale_value(self):
        self.assertEqual(provider_verdict(self.snapshot(), self.text, negative_fields=["uiaValue"]),
                         (False, "negative-still-exposed", ["uiaValue"]))

    def test_negative_observes_removal_on_same_channel(self):
        for options in ({"uiaValueStatus":"unsupported","uiaValue":None},
                        {"uiaValueStatus":"present","uiaValue":"1.01"}):
            self.assertEqual(provider_verdict(self.snapshot(**options), self.text,
                                             negative_fields=["uiaValue"]),
                             (True, "negative-cleared", []))

    def test_same_window_focus_change_invalidates_text(self):
        s = self.snapshot(focusedOwnedSlider=False, finalFocusStatus="focus-changed")
        self.assertEqual(provider_verdict(s, self.text),
                         (False, "unverified-final-focus", []))
        # Also fail closed if the helper omitted the final identity check.
        s = self.snapshot(finalFocusStatus="not-queried")
        self.assertEqual(provider_verdict(s, self.text),
                         (False, "unverified-final-focus", []))


class ClipGenerationTest(unittest.TestCase):
    def setUp(self):
        self.server = ClipServer(b"0123456789")
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.client = build_opener(ProxyHandler({}))

    def tearDown(self):
        self.server.unblock_all()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)

    def fetch(self, generation):
        req = Request(self.server.url + "?open=" + str(generation),
                      headers={"Range":"bytes=2-5"})
        with self.client.open(req, timeout=8) as res:
            return res.status, res.headers["Content-Range"], res.read()

    def test_stale_generation_cannot_satisfy_or_release_new_metadata_gate(self):
        old = self.server.prepare(1)
        new = self.server.prepare(2)
        old.release.set()
        # Deliberately make the old request AFTER generation 2 is prepared.
        self.assertEqual(self.fetch(1), (206, "bytes 2-5/10", b"2345"))
        self.assertTrue(old.requested.is_set())
        self.assertFalse(new.requested.is_set())
        self.assertFalse(new.release.is_set())
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
            current = executor.submit(self.fetch, 2)
            try:
                self.assertTrue(new.requested.wait(3))
                self.assertFalse(current.done(), "new bytes escaped the held metadata gate")
                # Even a second late old request cannot release new bytes.
                self.assertEqual(self.fetch(1), (206, "bytes 2-5/10", b"2345"))
                self.assertFalse(current.done())
            finally:
                new.release.set()
            self.assertEqual(current.result(timeout=3), (206, "bytes 2-5/10", b"2345"))

    def test_unregistered_generation_is_refused(self):
        current = self.server.prepare(1)
        with self.assertRaises(HTTPError) as cm:
            self.fetch(2)
        self.assertEqual(cm.exception.code, 404)
        self.assertFalse(current.requested.is_set())


if __name__ == "__main__":
    unittest.main()
