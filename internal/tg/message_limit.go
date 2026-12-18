package tg

import (
	"errors"
	"strings"
	"unicode/utf8"
)

// MaxMessageTextUnits is Telegram's ceiling for a message or a media caption.
// Telegram counts UTF-16 code units, which is what JavaScript's String.length
// and the entity offsets use; a Go rune count would let a single message carry
// twice the limit in emoji and fail on the server after the whole text was
// uploaded, so this is the one number both sides share.
const MaxMessageTextUnits = 4096

var (
	// ErrMessageTooLong means the text is over Telegram's ceiling; the caller
	// should shorten it before sending rather than having Telegram refuse the
	// request after the upload.
	ErrMessageTooLong = errors.New("the message is too long (4096 characters at most)")
	// ErrMessageEmpty means there is nothing to send or save.
	ErrMessageEmpty = errors.New("message is empty")
)

// MessageTextUnits counts a string in UTF-16 code units: one per rune, two for
// a rune outside the Basic Multilingual Plane (emoji, astral scripts). It is
// exactly the unit Telegram measures and JavaScript indexes.
func MessageTextUnits(text string) int {
	units := 0
	for _, r := range text {
		units++
		if r > 0xFFFF {
			units++
		}
	}
	return units
}

// ValidMessageText reports whether text can be sent or saved as a message or
// caption: not blank, valid UTF-8, and within Telegram's ceiling.
func ValidMessageText(text string) error {
	if strings.TrimSpace(text) == "" {
		return ErrMessageEmpty
	}
	if !utf8.ValidString(text) {
		return ErrMessageEmpty
	}
	if MessageTextUnits(text) > MaxMessageTextUnits {
		return ErrMessageTooLong
	}
	return nil
}

// ValidCaption reports whether a caption can travel with a media message: an
// empty caption is normal (a file with no words), but it must be valid UTF-8 and
// inside Telegram's ceiling, or the upload is spent before Telegram refuses it.
func ValidCaption(caption string) error {
	if caption == "" {
		return nil
	}
	if !utf8.ValidString(caption) {
		return ErrMessageEmpty
	}
	if MessageTextUnits(caption) > MaxMessageTextUnits {
		return ErrMessageTooLong
	}
	return nil
}

// ValidMessageLength is the half of ValidMessageText that always applies: valid
// UTF-8 and inside the ceiling. Emptiness is a rule about the message, not about
// the text, so the caller decides it once it knows what it is editing.
func ValidMessageLength(text string) error {
	if !utf8.ValidString(text) {
		return ErrMessageEmpty
	}
	if MessageTextUnits(text) > MaxMessageTextUnits {
		return ErrMessageTooLong
	}
	return nil
}
