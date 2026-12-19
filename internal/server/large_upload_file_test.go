package server

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"testing"
	"time"
)

// A child deliberately does not close its staged handle; Kill is the same
// OS process exit mechanism the installed Rust shell uses for its core.
func TestKilledUploadStageOwnerLeavesNoFile(t *testing.T) {
	dir := t.TempDir()
	child := exec.Command(os.Args[0], "-test.run=^TestUploadStageChild$")
	child.Env = append(os.Environ(), "UNO_STAGE_TEST_DIR="+dir)
	out, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	child.Stderr = os.Stderr
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = child.Process.Kill(); _ = child.Wait() })
	got := make(chan string, 1)
	go func() { line, _ := bufio.NewReader(out).ReadString('\n'); got <- line }()
	select {
	case line := <-got:
		if line != "stage written\n" {
			t.Fatalf("stage helper did not begin: %q", line)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("stage helper timed out")
	}
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	if err := child.Wait(); err == nil {
		t.Fatal("stage helper exited normally instead of being killed")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("a killed process left recoverable staged content: %v %v", entries, err)
	}
}

func TestUploadStageChild(t *testing.T) {
	dir := os.Getenv("UNO_STAGE_TEST_DIR")
	if dir == "" {
		t.Skip("only the process-kill harness runs this helper")
	}
	f, err := openPrivateUploadStage(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte("private synthetic file bytes")); err != nil {
		t.Fatal(err)
	}
	fmt.Println("stage written")
	time.Sleep(time.Minute)
	_ = f.Close()
	t.Fatal("the parent did not interrupt this helper")
}
