//go:build windows

package main

import (
	"fmt"
	"runtime"
	"syscall"
	"unsafe"
)

const (
	vkV        = 0x56
	vkControl  = 0x11
	vkLControl = 0xa2
	vkRControl = 0xa3

	hookCommandMessage = 0x8000 + 33
)

var (
	hookUser32            = syscall.NewLazyDLL("user32.dll")
	hookKernel32          = syscall.NewLazyDLL("kernel32.dll")
	setWindowsHook        = hookUser32.NewProc("SetWindowsHookExW")
	unhookWindowsHook     = hookUser32.NewProc("UnhookWindowsHookEx")
	callNextWindowsHook   = hookUser32.NewProc("CallNextHookEx")
	hookGetMessage        = hookUser32.NewProc("GetMessageW")
	hookPeekMessage       = hookUser32.NewProc("PeekMessageW")
	postHookThreadMessage = hookUser32.NewProc("PostThreadMessageW")
	hookGetThreadID       = hookKernel32.NewProc("GetCurrentThreadId")
	hookGetModuleHandle   = hookKernel32.NewProc("GetModuleHandleW")
	hookGetAsyncKeyState  = hookUser32.NewProc("GetAsyncKeyState")
)

type keyInput struct {
	virtualKey uint32
	down       bool
	pasteChord bool
}

type hookKeyData struct {
	virtualKey, scanCode, flags, ticks uint32
	extraInfo                          uintptr
}

type hookMessage struct {
	hwnd        uintptr
	message     uint32
	wparam      uintptr
	lparam      uintptr
	ticks       uint32
	x, y        int32
	privateData uint32
}

type hookCommand struct {
	enable bool
	result chan error
}

type pasteHooks struct {
	threadID uintptr
	commands chan hookCommand
}

func keyHeld(vk uintptr) bool {
	r, _, _ := hookGetAsyncKeyState.Call(vk)
	return r&0x8000 != 0
}

func newPasteHooks(onKey func(keyInput) bool, onPointer func()) *pasteHooks {
	h := &pasteHooks{commands: make(chan hookCommand, 8)}
	ready := make(chan uintptr, 1)
	go h.run(ready, onKey, onPointer)
	h.threadID = <-ready
	return h
}

func (h *pasteHooks) send(cmd hookCommand) error {
	h.commands <- cmd
	if ok, _, err := postHookThreadMessage.Call(h.threadID, hookCommandMessage, 0, 0); ok == 0 {
		return fmt.Errorf("通知粘贴钩子: %w", err)
	}
	return nil
}

func (h *pasteHooks) enable() error {
	done := make(chan error, 1)
	if err := h.send(hookCommand{enable: true, result: done}); err != nil {
		return err
	}
	return <-done
}

func (h *pasteHooks) disable() {
	// Callers may be inside this hook's callback. Do not wait on its message loop.
	select {
	case h.commands <- hookCommand{}:
		postHookThreadMessage.Call(h.threadID, hookCommandMessage, 0, 0)
	default:
	}
}

func (h *pasteHooks) run(ready chan<- uintptr, onKey func(keyInput) bool, onPointer func()) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	var msg hookMessage
	hookPeekMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 0)
	tid, _, _ := hookGetThreadID.Call()
	ready <- tid
	instance, _, _ := hookGetModuleHandle.Call(0)
	next := func(code int32, wparam, lparam uintptr) uintptr {
		r, _, _ := callNextWindowsHook.Call(0, uintptr(code), wparam, lparam)
		return r
	}
	keyCallback := syscall.NewCallback(func(code int32, wparam, lparam uintptr) uintptr {
		if code == 0 && lparam != 0 {
			data := (*hookKeyData)(unsafe.Pointer(lparam))
			const injected = 0x10
			const keyUp = 0x80
			if data.flags&injected == 0 {
				pasteChord := data.virtualKey == vkV && keyHeld(vkControl) &&
					!keyHeld(0x10) && !keyHeld(0x12) && !keyHeld(0x5b) && !keyHeld(0x5c)
				if onKey(keyInput{data.virtualKey, data.flags&keyUp == 0, pasteChord}) {
					return 1
				}
			}
		}
		return next(code, wparam, lparam)
	})
	mouseCallback := syscall.NewCallback(func(code int32, wparam, lparam uintptr) uintptr {
		if code == 0 {
			switch wparam {
			case 0x0201, 0x0204, 0x0207, 0x020b, 0x020a, 0x020e:
				onPointer()
			}
		}
		return next(code, wparam, lparam)
	})
	var keyboard, mouse uintptr
	uninstall := func() {
		if keyboard != 0 {
			unhookWindowsHook.Call(keyboard)
			keyboard = 0
		}
		if mouse != 0 {
			unhookWindowsHook.Call(mouse)
			mouse = 0
		}
	}
	defer uninstall()
	for {
		r, _, _ := hookGetMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		if msg.message != hookCommandMessage {
			continue
		}
		cmd := <-h.commands
		if !cmd.enable {
			uninstall()
			continue
		}
		if keyboard != 0 && mouse != 0 {
			cmd.result <- nil
			continue
		}
		var err error
		keyboard, _, err = setWindowsHook.Call(13, keyCallback, instance, 0)
		if keyboard != 0 {
			mouse, _, err = setWindowsHook.Call(14, mouseCallback, instance, 0)
		}
		if keyboard == 0 || mouse == 0 {
			uninstall()
			cmd.result <- fmt.Errorf("暂无法启用顺序粘贴: %w", err)
		} else {
			cmd.result <- nil
		}
	}
}
