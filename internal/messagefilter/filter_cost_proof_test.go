package messagefilter

import (
 "fmt"
 "regexp/syntax"
 "strings"
 "testing"
 "time"
)

// Proof-only timing sample. The product never makes decisions from wall time.
// Every expression is valid under the existing per-expression bound, and the
// unanchored nonmatch keeps many NFA states alive without catastrophic backtracking.
func TestRegexCostProof(t *testing.T) {
 pattern := "[ab]{400}c"
 ast, err := syntax.Parse(pattern, syntax.Perl)
 if err != nil { t.Fatal(err) }
 prog, err := syntax.Compile(ast.Simplify())
 if err != nil { t.Fatal(err) }
 t.Logf("PROOF expressionCost=%d programInstructions=%d textBytes=%d", expressionCost(ast),len(prog.Inst),MaxTextBytes)
 text:=strings.Repeat("a",MaxTextBytes)
 for _,count:=range []int{1,4,32} {
  rules:=make([]Rule,count)
  for i:=range rules{rules[i]=Rule{ID:fmt.Sprintf("cost-%d",i),Pattern:pattern,Mode:"regex",Enabled:true}}
  m,err:=Compile(Policy{Enabled:true,SharedInChats:true,Rules:rules})
  if err!=nil{t.Fatal(err)}
  start:=time.Now()
  got:=m.Evaluate(ordinary("user:9",text))
  elapsed:=time.Since(start)
  if got.Hidden||got.Limited{t.Fatalf("unexpected original result: %+v",got)}
  t.Logf("PROOF rules=%d rows=1 elapsed=%s projected_250=%s",count,elapsed,elapsed*250)
 }
}
