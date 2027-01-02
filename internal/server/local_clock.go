package server

import "time"

// Send a compact list once per launch instead of an IPC request per row.
// Telegram history starts in 2013. Sample weekly and refine each transition
// to the second so a Ramadan change never shifts the entire day.
func clockTransitions(offset func(int64) (int64, bool), endYear int) [][2]int64 {
	start := time.Date(2012, 1, 1, 0, 0, 0, 0, time.UTC).Unix()
	end := time.Date(endYear, 1, 1, 0, 0, 0, 0, time.UTC).Unix()
	last, ok := offset(start)
	if !ok {
		return nil
	}
	rows := [][2]int64{{start, last}}
	for t := start; t < end; {
		next := min(t+7*86400, end)
		v, ok := offset(next)
		if !ok {
			return nil
		}
		if v != last {
			lo, hi := t, next
			for hi-lo > 1 {
				mid := (hi + lo) / 2
				x, ok := offset(mid)
				if !ok {
					return nil
				}
				if x == last {
					lo = mid
				} else {
					hi = mid
				}
			}
			rows = append(rows, [2]int64{hi, v})
			last = v
		}
		t = next
	}
	return rows
}
