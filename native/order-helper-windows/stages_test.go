package main

import (
	"testing"
	"time"
)

func TestStagesWaitForTextReadAndPhysicalKeysUp(t *testing.T) {
	now := time.Unix(20, 0)
	s := newPasteTiming(now, 3)
	if !s.canStart(now, 3) || s.canStart(now, 4) || s.canStart(now.Add(copyLifetime), 3) {
		t.Fatal("must only arm the current clipboard for one bounded interval")
	}
	s.begin(now, 7, 111)
	if s.canStageFiles(now, 7) || s.textRead(now, 8, 123) {
		t.Fatal("an unrelated application's clipboard read must not stage files")
	}
	readAt := now.Add(5 * time.Millisecond)
	if !s.textRead(readAt, 8, 111) || s.canStageFiles(readAt, 8) {
		t.Fatal("must leave the text in place until the real paste keys are released")
	}
	s.keysUpAt = now.Add(22 * time.Millisecond)
	if !s.canStageFiles(s.keysUpAt, 8) || s.canStageFiles(s.keysUpAt, 9) {
		t.Fatal("a new clipboard copy must cancel the second stage")
	}
	if s.canStageFiles(now.Add(pasteReadLimit), 8) {
		t.Fatal("must never send after the first paste has timed out")
	}
}

func TestTextPatternBlankDraftAndConfirmedPaste(t *testing.T) {
	for _, value := range []string{"", "\r\n", "\u2029"} {
		if !blankTextPatternDocument(value, 0) || blankTextPatternDocument(value, 1) {
			t.Fatalf("blank editor must also have no embedded attachments: %q", value)
		}
	}
	for _, value := range []string{"\ufffc", " ", "\n\n", "已有草稿"} {
		if blankTextPatternDocument(value, 0) {
			t.Fatalf("treated existing draft as empty: %q", value)
		}
	}
	const text = "订单号：00123\n订单备注：  保留空格"
	for _, value := range []string{text, "订单号：00123\r\n订单备注：  保留空格\r\n", "订单号：00123\u2029订单备注：  保留空格\u2029"} {
		if !pastedOrderTextMatches(value, text) {
			t.Fatalf("rejected order text with editor line endings: %q", value)
		}
	}
	for _, value := range []string{"", "旧草稿\n" + text, text + "\n其他内容", "订单号：00123\n订单备注：保留空格"} {
		if pastedOrderTextMatches(value, text) {
			t.Fatalf("accepted different draft contents: %q", value)
		}
	}
}
