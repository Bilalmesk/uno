package test

import (
	"reflect"
	"testing"

	"gopkg.in/yaml.v2"
)

func TestTrayProbeTokenPermissions(t *testing.T) {
	var workflow struct {
		Permissions map[string]string
		Jobs        map[string]struct {
			Permissions interface{}
		}
	}
	body := readFile(t, "../.github/workflows/tray-menu-probe.yml")
	if err := yaml.Unmarshal([]byte(body), &workflow); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(workflow.Permissions, map[string]string{"contents": "read"}) {
		t.Errorf("tray probe should grant only contents: read, got %v", workflow.Permissions)
	}
	for name, job := range workflow.Jobs {
		if job.Permissions != nil {
			t.Errorf("job %s must inherit the workflow's read-only token", name)
		}
	}
}
