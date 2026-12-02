package main

import (
	"strings"
	"time"
)

const (
	copyLifetime   = 60 * time.Second
	pasteReadLimit = 1500 * time.Millisecond
)

var draftLineEndings = strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u2028", "\n", "\u2029", "\n")

func blankTextPatternDocument(text string, objects int32) bool {
	if objects != 0 {
		return false
	}
	normalized := draftLineEndings.Replace(text)
	return normalized == "" || normalized == "\n"
}

func pastedOrderTextMatches(value, orderText string) bool {
	// Different editors expose the appended line break as CR, CRLF or a
	// paragraph separator. Preserve the customer's whitespace inside the text.
	normalize := func(s string) string { return strings.TrimRight(draftLineEndings.Replace(s), "\n") }
	expected := normalize(orderText)
	return expected != "" && normalize(value) == expected
}

type pasteTiming struct {
	armedUntil time.Time
	started    time.Time
	textReadAt time.Time
	keysUpAt   time.Time
	sequence   uint32
	targetPID  uint32
}

func newPasteTiming(at time.Time, sequence uint32) pasteTiming {
	return pasteTiming{armedUntil: at.Add(copyLifetime), sequence: sequence}
}

func (p *pasteTiming) canStart(at time.Time, sequence uint32) bool {
	return p.started.IsZero() && at.Before(p.armedUntil) && sequence == p.sequence
}

func (p *pasteTiming) begin(at time.Time, sequence, targetPID uint32) {
	p.started, p.sequence, p.targetPID = at, sequence, targetPID
}

// Windows signals a deferred render as the reader requests the text. The
// clipboard mutex is still owned by that reader while it fetches the bytes.
func (p *pasteTiming) textRead(at time.Time, sequence, readerPID uint32) bool {
	if p.timedOut(at) || !p.textReadAt.IsZero() || (readerPID != 0 && readerPID != p.targetPID) {
		return false
	}
	p.textReadAt, p.sequence = at, sequence
	return true
}

func (p *pasteTiming) timedOut(at time.Time) bool {
	return p.started.IsZero() || !at.Before(p.started.Add(pasteReadLimit))
}

func (p *pasteTiming) canStageFiles(at time.Time, sequence uint32) bool {
	return !p.timedOut(at) && !p.textReadAt.IsZero() && !p.keysUpAt.IsZero() && sequence == p.sequence
}
