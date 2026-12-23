package diag

import "testing"

// Deliberately failing, on a throwaway branch, to prove the report-failures job
// names the test it failed on.
func TestProofThatTheReportNamesAFailingTest(t *testing.T) {
	t.Fatal("this test fails on purpose: the proof branch for #602")
}
