//go:build windows

package main

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

const syntheticPasteTag = 0x4c535450

type activePaste struct {
	timing       pasteTiming
	proof        ClipboardContent
	target       FocusSnapshot
	interruption uint64
	vUp          bool
	ctrlUp       bool
	candidate    *focusCandidate
	wake         chan struct{}
}

type focusCandidate struct {
	target FocusSnapshot
	at     time.Time
	epoch  uint64
}

type handoffController struct {
	owner         *ClipboardOwner
	hooks         *pasteHooks
	mu            sync.Mutex
	active        *activePaste
	interruptions atomic.Uint64
}

func newHandoffController() (*handoffController, error) {
	c := &handoffController{}
	owner, err := NewClipboardOwner(func(event RenderEvent) {
		// The clipboard is locked by the paste receiver during the callback.
		go c.onTextRead(event)
	})
	if err != nil {
		return nil, err
	}
	c.owner = owner
	c.hooks = newPasteHooks(c.onKey, c.onPointer)
	return c, nil
}

func prepareFiles(p handoffPacket) ([]string, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return nil, err
	}
	root := filepath.Join(cache, "LogoStudioHandoff")
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	folder, err := os.MkdirTemp(root, "copy-")
	if err != nil {
		return nil, err
	}
	files := []string{filepath.Join(folder, "效果确认.png"), filepath.Join(folder, p.PLTFilename)}
	if err := os.WriteFile(files[0], p.ProofPNG, 0600); err != nil {
		os.RemoveAll(folder)
		return nil, err
	}
	if err := os.WriteFile(files[1], []byte(p.PLT), 0600); err != nil {
		os.RemoveAll(folder)
		return nil, err
	}
	return files, nil
}

func (c *handoffController) copy(p handoffPacket) (copyResult, error) {
	files, err := prepareFiles(p)
	if err != nil {
		return copyResult{}, fmt.Errorf("无法保存交接附件")
	}
	combo := ClipboardContent{Text: p.OrderText, Files: files}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.finish(c.active, true)

	sequence, err := c.owner.Publish(combo)
	if err != nil {
		os.RemoveAll(filepath.Dir(files[0]))
		return copyResult{}, fmt.Errorf("无法写入 Windows 剪贴板，请重试")
	}
	result := copyResult{
		FileCount: 2, Files: []string{"效果确认.png", p.PLTFilename},
		TextCopied: p.OrderText != "", StagedPasteStatus: "not-needed",
	}
	if !p.StagePaste || p.OrderText == "" {
		return result, nil
	}
	if err := c.hooks.enable(); err != nil {
		result.StagedPasteStatus = "unavailable"
		return result, nil
	}
	session := &activePaste{timing: newPasteTiming(time.Now(), sequence), proof: combo, wake: make(chan struct{}, 1)}
	c.active = session
	go c.sampleFocus(session)
	result.StagedPasteStatus = "ready"
	time.AfterFunc(copyLifetime, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if session.timing.started.IsZero() {
			c.finish(session, false)
		}
	})
	return result, nil
}

// finish requires the controller lock. Restoration never overwrites a new
// copy made while the receiver was processing the stages.
func (c *handoffController) finish(s *activePaste, restore bool) {
	if s == nil || c.active != s {
		return
	}
	c.active = nil
	c.hooks.disable()
	if restore && !s.timing.started.IsZero() {
		c.restore(s.proof, s.timing.sequence)
	}
}

func (c *handoffController) restore(proof ClipboardContent, expected uint32) {
	proof.ExpectedSequence = &expected
	go func() {
		for range 8 {
			if c.owner.Sequence() != expected {
				return
			}
			if _, err := c.owner.Publish(proof); err == nil {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
	}()
}

func (c *handoffController) onPointer() {
	c.interruptions.Add(1)
	if !c.mu.TryLock() {
		return
	}
	defer c.mu.Unlock()
	if c.active != nil && !c.active.timing.started.IsZero() {
		c.finish(c.active, true)
	}
}

func (c *handoffController) onKey(key keyInput) bool {
	if !c.mu.TryLock() {
		c.interruptions.Add(1)
		return false
	}
	defer c.mu.Unlock()
	s := c.active
	if s == nil {
		return false
	}
	now := time.Now()
	if !s.timing.started.IsZero() {
		switch {
		case !key.down && key.virtualKey == vkV:
			s.vUp = true
		case !key.down && (key.virtualKey == vkControl || key.virtualKey == vkLControl || key.virtualKey == vkRControl):
			s.ctrlUp = true
		case key.down && key.virtualKey == vkV && !s.vUp:
			return true // Do not paste the same text again on OS key-repeat.
		case key.down:
			c.interruptions.Add(1)
			c.finish(s, true)
			return false
		}
		if s.vUp && s.ctrlUp && s.timing.keysUpAt.IsZero() {
			s.timing.keysUpAt = now
			s.notify()
		}
		return false
	}
	if !key.down || !key.pasteChord {
		return false
	}
	if !s.timing.canStart(now, c.owner.Sequence()) {
		c.finish(s, false)
		return false
	}
	candidate := s.candidate
	if candidate == nil || candidate.epoch != c.interruptions.Load() ||
		now.Sub(candidate.at) > 400*time.Millisecond || !SameNativeFocus(candidate.target) {
		c.finish(s, false)
		log.Print("当前输入框未确认支持顺序粘贴，已放行标准粘贴。")
		return false
	}
	expected := s.timing.sequence
	textSequence, err := c.owner.Publish(ClipboardContent{
		Text: s.proof.Text + "\r\n", DelayedText: true, ExpectedSequence: &expected,
	})
	if err != nil {
		c.finish(s, false)
		if textSequence != 0 {
			c.restore(s.proof, textSequence)
		}
		return false
	}
	s.target = candidate.target
	s.interruption = c.interruptions.Load()
	s.timing.begin(now, textSequence, candidate.target.PID)
	go c.waitForFiles(s)
	// The user's unchanged Ctrl+V performs the text paste.
	return false
}

func (c *handoffController) sampleFocus(s *activePaste) {
	ticker := time.NewTicker(45 * time.Millisecond)
	defer ticker.Stop()
	for {
		c.mu.Lock()
		active := c.active == s && s.timing.started.IsZero()
		c.mu.Unlock()
		if !active {
			return
		}
		at, epoch := time.Now(), c.interruptions.Load()
		target, err := CaptureFocus()
		c.mu.Lock()
		if c.active == s && s.timing.started.IsZero() && c.interruptions.Load() == epoch {
			s.candidate = nil
			if err == nil && target.KnownEditable && !target.PasswordStyle && !target.SecureUnknown && target.ValueReadable && target.Empty {
				s.candidate = &focusCandidate{target: target, at: at, epoch: epoch}
			}
		}
		c.mu.Unlock()
		<-ticker.C
	}
}

func (c *handoffController) onTextRead(event RenderEvent) {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.active
	if s == nil {
		return
	}
	if event.OwnerLost && c.owner.Sequence() != s.timing.sequence {
		c.finish(s, false)
		return
	}
	if s.timing.started.IsZero() || event.AllFormats || event.At.Before(s.timing.started) ||
		event.Format != 13 || c.owner.Sequence() != event.Sequence {
		return
	}
	// Update the expected sequence even on an unrelated clipboard read, since
	// delayed rendering itself changes the clipboard sequence.
	s.timing.sequence = event.Sequence
	if !event.Succeeded || !s.timing.textRead(event.At, event.Sequence, event.ReaderPID) {
		log.Print("未能确认目标程序读取了订单文字，已停止后续附件粘贴。")
		c.finish(s, true)
		return
	}
	s.notify()
}

func (s *activePaste) notify() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (c *handoffController) waitForFiles(s *activePaste) {
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
		case <-s.wake:
		}
		now := time.Now()
		c.mu.Lock()
		if c.active != s {
			c.mu.Unlock()
			return
		}
		if s.timing.timedOut(now) || c.interruptions.Load() != s.interruption || !SameNativeFocus(s.target) {
			log.Print("顺序粘贴已停止，请核对草稿。")
			c.finish(s, true)
			c.mu.Unlock()
			return
		}
		if !s.timing.canStageFiles(now, c.owner.Sequence()) || keyHeld(vkControl) {
			c.mu.Unlock()
			continue
		}
		confirmed, err := FocusedValueContains(s.target, s.proof.Text)
		if err != nil || c.interruptions.Load() != s.interruption || s.timing.timedOut(time.Now()) {
			c.finish(s, true)
			c.mu.Unlock()
			return
		}
		if !confirmed {
			c.mu.Unlock()
			continue
		}
		confirmedAt := time.Now()
		expected := s.timing.sequence
		attachmentSeq, err := c.owner.Publish(ClipboardContent{Files: s.proof.Files, ExpectedSequence: &expected})
		if err != nil {
			if attachmentSeq != 0 {
				s.timing.sequence = attachmentSeq
				c.finish(s, true)
				c.mu.Unlock()
				return
			}
			c.mu.Unlock()
			continue
		}
		s.timing.sequence = attachmentSeq
		if c.interruptions.Load() != s.interruption || !SameFocus(s.target) || c.owner.Sequence() != attachmentSeq {
			c.finish(s, true)
			c.mu.Unlock()
			return
		}
		if err := SendPaste(s.target, syntheticPasteTag); err != nil {
			log.Print("附件粘贴没有触发，请核对当前输入框。")
			c.finish(s, true)
			c.mu.Unlock()
			return
		}
		log.Printf("已触发附件粘贴。首段确认 %.1f ms，确认到附件触发 %.1f ms。", milliseconds(confirmedAt.Sub(s.timing.started)), milliseconds(time.Since(confirmedAt)))
		c.finish(s, false)
		c.mu.Unlock()
		// Give the receiver time to finish reading the files before restoring the
		// combined representation. Abort restoration on an intervening user copy.
		time.AfterFunc(600*time.Millisecond, func() { c.restore(s.proof, attachmentSeq) })
		return
	}
}

func milliseconds(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }

func main() {
	log.SetFlags(log.Ltime)
	c, err := newHandoffController()
	if err == nil {
		defer c.owner.Close()
		log.Printf("定制交接助手 Windows %s 已开启。请保持此窗口运行，关闭窗口可退出。", localHelperVersion)
		err = serveLocalCopy(c.copy)
	}
	if err != nil {
		log.Printf("助手未能启动：%v", err)
		time.Sleep(5 * time.Second)
		os.Exit(1)
	}
}
