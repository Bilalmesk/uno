package download

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestBenignSelectedFolderDiagnostic(t *testing.T) {
	p:=filepath.Join(t.TempDir(),"Chosen Folder")
	if err:=os.MkdirAll(p,0o700);err!=nil {t.Fatal(err)}
	info,err:=os.Stat(p)
	if err!=nil||!info.IsDir(){t.Fatalf("ordinary folder stat: %v",err)}
	real,err:=filepath.EvalSymlinks(p)
	t.Logf("host=%s requested=%q canonical=%q canonicalErr=%v equalFold=%v usable=%v",runtime.GOOS,p,real,err,strings.EqualFold(p,real),UsableFolder(p))
	if err!=nil {t.Fatal(err)}
}
