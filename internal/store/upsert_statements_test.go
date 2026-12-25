package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// The upsert path is held to a statement count rather than to a clock.
//
// A ratio against one raw statement was tried and dropped: the same code read
// 13.5x on the machine it was written on, 17.2x and 17.7x on another, and 18.7x
// on a CI runner, while the shape it was meant to catch read 19x. Those ranges
// overlap, so a bound that lets today's code through cannot catch that shape -
// the number was measuring the machine, not the code.
//
// A count does not move with the machine. What it holds is the rule the ratio
// was reaching for: the decision about a write belongs outside the statement, so
// a steady write issues the same statements whatever the switch says and
// whatever the row held before. A decision that comes back as its own query, or
// a setting read that comes back per write, shows up here on any machine, at any
// speed, with or without the race detector.
//
// The cost itself is still worth knowing, so it is measured rather than gated:
// internal/store/upsert_measure_test.go, behind the measure tag, run by the
// upsert-cost-measure workflow, which records the number with the machine.

// stmtCounter counts the statements that reach the driver, and keeps what they
// were so a failure says which statement appeared.
type stmtCounter struct {
	n    atomic.Int64
	mu   sync.Mutex
	seen []string
}

func (c *stmtCounter) add(q string) {
	c.n.Add(1)
	c.mu.Lock()
	if len(c.seen) < 32 {
		flat := strings.Join(strings.Fields(q), " ")
		if len(flat) > 48 {
			flat = flat[:48]
		}
		c.seen = append(c.seen, flat)
	}
	c.mu.Unlock()
}

func (c *stmtCounter) take() (int64, []string) {
	n := c.n.Swap(0)
	c.mu.Lock()
	defer c.mu.Unlock()
	seen := c.seen
	c.seen = nil
	return n, seen
}

// countingConnector opens the same database the store has open, through the same
// driver, and hands back a connection that counts what it is asked to run.
type countingConnector struct {
	inner driver.Driver
	dsn   string
	count *stmtCounter
}

func (c countingConnector) Connect(context.Context) (driver.Conn, error) {
	conn, err := c.inner.Open(c.dsn)
	if err != nil {
		return nil, err
	}
	return &countingConn{Conn: conn, count: c.count}, nil
}

func (c countingConnector) Driver() driver.Driver { return c.inner }

type countingConn struct {
	driver.Conn
	count *stmtCounter
}

func (c *countingConn) ExecContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	c.count.add(q)
	if e, ok := c.Conn.(driver.ExecerContext); ok {
		return e.ExecContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *countingConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	c.count.add(q)
	if qy, ok := c.Conn.(driver.QueryerContext); ok {
		return qy.QueryContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *countingConn) PrepareContext(ctx context.Context, q string) (driver.Stmt, error) {
	c.count.add(q)
	if p, ok := c.Conn.(driver.ConnPrepareContext); ok {
		return p.PrepareContext(ctx, q)
	}
	return c.Conn.Prepare(q)
}

func (c *countingConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if b, ok := c.Conn.(driver.ConnBeginTx); ok {
		return b.BeginTx(ctx, opts)
	}
	return c.Conn.Begin()
}

// countStatements runs one call with the store on the counting connection and
// reports how many statements it issued and which they were.
func countStatements(t *testing.T, st *Store, dsn string, count *stmtCounter, work func()) (int64, []string) {
	t.Helper()
	db := sql.OpenDB(countingConnector{inner: st.db.Driver(), dsn: dsn, count: count})
	defer db.Close()
	real := st.db
	st.db = db
	defer func() { st.db = real }()
	count.take()
	work()
	return count.take()
}

func TestUpsertIssuesTheSameStatementsWhateverTheSwitchSays(t *testing.T) {
	path := t.TempDir() + "/statements.db"
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	dsn := "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	count := &stmtCounter{}
	m := Message{PeerKey: "user:8", MsgID: 1, SenderKey: "user:8", TS: 100, Text: "a line", Noforwards: ProtectionAllowed}
	writes := 0
	replace := func() {
		writes++
		m.EditTS++
		m.Text = "a line, edited " + strings.Repeat("x", writes)
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	// The first write is an insert: there is no wording to keep, so it asks
	// nothing. The writes after it replace a row, and those are what the switch
	// is about.
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}

	// Each phase starts with one write after the flip: that one reads the
	// setting, which TestKeepSettingIsReadOnceForManyWrites already holds to one
	// read per change. What is counted here is the steady write after it.
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":false}`); err != nil {
		t.Fatal(err)
	}
	replace()
	off, offSeen := countStatements(t, st, dsn, count, replace)

	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
	replace()
	on, onSeen := countStatements(t, st, dsn, count, replace)
	if kept := historyOf(t, st, m.PeerKey, m.MsgID); kept.EditHistory == "" {
		t.Fatalf("the switch was on and the write kept nothing: %+v", kept)
	}

	if on != off {
		t.Fatalf("a steady write issued %d statements with the switch on (%v) and %d with it off (%v); the decision belongs outside the statement", on, onSeen, off, offSeen)
	}
	// The shape: one read of the prior row, one write of the row, and two writes
	// of the search row (the delete and the insert). Five is the room a second
	// index or a tombstone needs without the rule being broken; a setting read
	// that came back per write, or the decision asked as its own query, would
	// show as a sixth.
	if on != 4 {
		t.Fatalf("a steady write issued %d statements (%v); the write path is one read of the prior row, one write of the row and two of the search row", on, onSeen)
	}
}
