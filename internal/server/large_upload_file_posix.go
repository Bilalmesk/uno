//go:build !windows

package server

import "os"

// The stage has no usable pathname before any attachment bytes are written.
// Even a forced process exit closes its only descriptor and frees the file.
func openPrivateUploadStage(dir string) (*os.File, error) {
	f, err := os.CreateTemp(dir, stagePrefix)
	if err != nil {
		return nil, err
	}
	if err := os.Remove(f.Name()); err != nil {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}
