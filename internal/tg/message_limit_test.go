package tg

import (
	"errors"
	"strings"
	"testing"
)

// Telegram's message/caption ceiling is 4096 UTF-16 code units, the unit
// JavaScript's String.length uses. A rune count would let astral emoji pass
// twice the real limit, so the counter has to count the same units.
func TestMessageTextUnitsCountsUTF16LikeTelegram(t *testing.T) {
	cases := []struct {
		text string
		want int
	}{
		{"", 0},
		{"hello", 5},
		{"مرحبا", 5},
		{"😀", 2},       // astral rune: two UTF-16 units
		{"😀😀😀", 6},     // three astral runes
		{"a😀b", 4},     // one BMP on each side
		{"é", 1},       // precomposed letter is one unit
		{"e\u0301", 2}, // combining mark is its own unit
	}
	for _, c := range cases {
		if got := MessageTextUnits(c.text); got != c.want {
			t.Errorf("MessageTextUnits(%q) = %d, want %d", c.text, got, c.want)
		}
	}
}

func TestValidMessageTextBounds(t *testing.T) {
	if err := ValidMessageText(""); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("empty: %v", err)
	}
	if err := ValidMessageText("   \n\t "); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("blank: %v", err)
	}
	if err := ValidMessageText(strings.Repeat("a", MaxMessageTextUnits)); err != nil {
		t.Fatalf("exactly at the limit must pass: %v", err)
	}
	if err := ValidMessageText(strings.Repeat("a", MaxMessageTextUnits+1)); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("one over the limit must be refused: %v", err)
	}
	// 2048 astral emoji are 4096 UTF-16 units and pass; 2049 are 4098 and are
	// refused, even though their rune count is half the limit.
	if err := ValidMessageText(strings.Repeat("😀", 2048)); err != nil {
		t.Fatalf("2048 astral emoji (4096 units) must pass: %v", err)
	}
	if err := ValidMessageText(strings.Repeat("😀", 2049)); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("2049 astral emoji (4098 units) must be refused: %v", err)
	}
	if err := ValidMessageText("ok\xff"); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("invalid UTF-8 must be refused: %v", err)
	}
}

// SendText and EditMessage refuse an over-long message before any network
// call: Telegram would otherwise reject it only after the whole text was on
// the wire. No client is attached here, so a validation miss would return the
// offline error instead of the limit error.
func TestSendAndEditRefuseOverlongTextBeforeTheNetwork(t *testing.T) {
	m := &Manager{}
	tooLong := strings.Repeat("a", MaxMessageTextUnits+1)
	if _, err := m.SendText(t.Context(), "user:1", tooLong, 0); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("SendText over the limit: %v", err)
	}
	if _, err := m.EditMessage(t.Context(), "user:1", 5, tooLong); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("EditMessage over the limit: %v", err)
	}
	if _, err := m.SendText(t.Context(), "user:1", "   ", 0); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("SendText blank: %v", err)
	}
	if _, err := m.EditMessage(t.Context(), "user:1", 5, " "); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("EditMessage blank: %v", err)
	}
}

func TestValidCaptionAllowsEmptyAndBoundsTheRest(t *testing.T) {
	// A file with no caption is normal; a caption over the ceiling is not, and
	// it must be refused before the upload is spent.
	if err := ValidCaption(""); err != nil {
		t.Fatalf("an empty caption must be allowed, got %v", err)
	}
	if err := ValidCaption(strings.Repeat("a", MaxMessageTextUnits)); err != nil {
		t.Fatalf("a caption at the ceiling must be allowed, got %v", err)
	}
	if err := ValidCaption(strings.Repeat("a", MaxMessageTextUnits+1)); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("a caption over the ceiling must be refused, got %v", err)
	}
	if err := ValidCaption(strings.Repeat("😀", 2049)); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("the ceiling is counted in UTF-16 units for a caption too, got %v", err)
	}
	if err := ValidCaption("\xff"); !errors.Is(err, ErrMessageEmpty) {
		t.Fatalf("invalid UTF-8 in a caption must be refused, got %v", err)
	}
}

func TestValidMessageLengthIgnoresEmptiness(t *testing.T) {
	// Clearing a media caption is a real edit, so emptiness is not this
	// function's business; length still is.
	if err := ValidMessageLength(""); err != nil {
		t.Fatalf("an empty text is a question for the caller, got %v", err)
	}
	if err := ValidMessageLength(strings.Repeat("a", MaxMessageTextUnits+1)); !errors.Is(err, ErrMessageTooLong) {
		t.Fatalf("a text over the ceiling must be refused, got %v", err)
	}
}
