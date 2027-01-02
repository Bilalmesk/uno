package server

import (
	"golang.org/x/sys/windows"
	"time"
	"unsafe"
)

// Ask Windows for the rule in force at the message instant, including
// historical changes. Go's time.Local can repeat this year's rules.
var toLocal = windows.NewLazySystemDLL("kernel32.dll").NewProc("SystemTimeToTzSpecificLocalTimeEx")

func windowsOffset(ts int64) (int64, bool) {
	d := time.Unix(ts, 0).UTC()
	in := windows.Systemtime{Year: uint16(d.Year()), Month: uint16(d.Month()), Day: uint16(d.Day()), Hour: uint16(d.Hour()), Minute: uint16(d.Minute()), Second: uint16(d.Second())}
	var out windows.Systemtime
	ok, _, _ := toLocal.Call(0, uintptr(unsafe.Pointer(&in)), uintptr(unsafe.Pointer(&out)))
	if ok == 0 {
		return 0, false
	}
	wall := time.Date(int(out.Year), time.Month(out.Month), int(out.Day), int(out.Hour), int(out.Minute), int(out.Second), 0, time.UTC)
	return wall.Unix() - ts, true
}

func localClock() [][2]int64 {
	return clockTransitions(windowsOffset, time.Now().UTC().Year()+2)
}
