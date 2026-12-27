package bulkplan

import "testing"

func TestPreviewDoesNotCreditImpossibleOffset(t *testing.T) {
	lines,n,bytes:=Plan([]Episode{{MsgID:1,Size:1000,FileID:9,Done:2000}},nil,func(int)string{return "fixture"})
	t.Logf("impossible offset response: %+v count=%d bytes=%d",lines,n,bytes)
	if n!=1||bytes!=1000||lines[0].Partial||lines[0].Done!=0{
		t.Fatalf("impossible progress credited as complete: %+v, bytes=%d",lines,bytes)
	}
}
