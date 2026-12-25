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

// countingStore opens a store whose connection counts what it is asked to run.
//
// The swap happens before the store is used and nothing else ever holds it: the
// store is this test's own, it starts no goroutines, and every call in the test
// runs on the test's goroutine. A swap of a live store's connection would be a
// race the detector would find later, which is the shape of failure this file
// exists because of, so it is confined here rather than taken on trust.
func countingStore(t *testing.T, path string, count *stmtCounter) *Store {
	t.Helper()
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	real := st.db
	st.db = sql.OpenDB(countingConnector{
		inner: real.Driver(),
		dsn:   "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)",
		count: count,
	})
	t.Cleanup(func() {
		_ = st.db.Close()
		_ = real.Close()
	})
	return st
}

// countStatements reports how many statements one call issued, and which.
func countStatements(count *stmtCounter, work func()) (int64, []string) {
	count.take()
	work()
	return count.take()
}

func TestUpsertIssuesTheSameStatementsWhateverTheSwitchSays(t *testing.T) {
	count := &stmtCounter{}
	st := countingStore(t, t.TempDir()+"/statements.db", count)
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
	off, offSeen := countStatements(count, replace)

	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
	replace()
	on, onSeen := countStatements(count, replace)
	if kept := historyOf(t, st, m.PeerKey, m.MsgID); kept.EditHistory == "" {
		t.Fatalf("the switch was on and the write kept nothing: %+v", kept)
	}

	if on != off {
		t.Fatalf("a steady write issued %d statements with the switch on (%v) and %d with it off (%v); the decision belongs outside the statement", on, onSeen, off, offSeen)
	}
	// The shape, and it is exactly four: one read of the prior row, one write of
	// the row, and two writes of the search row (the delete and the insert). A
	// fifth statement is the thing this holds against: a setting read that came
	// back per write, or the decision about the write asked as its own query.
	// A change that legitimately needs a fifth statement changes this number and
	// says why here, rather than finding room in a bound that allows it.
	if on != 4 {
		t.Fatalf("a steady write issued %d statements (%v); the write path is one read of the prior row, one write of the row and two of the search row", on, onSeen)
	}
}
