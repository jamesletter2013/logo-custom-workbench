//go:build windows

package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf16"
	"unicode/utf8"
	"unsafe"
)

const (
	CFUnicodeText         uint32 = 13
	CFHDrop               uint32 = 15
	winGMEMMoveable              = 0x0002
	winWMRenderFormat            = 0x0305
	winWMRenderAllFormats        = 0x0306
	winWMDestroyClipboard        = 0x0307
	winWMOwnerCommand            = 0x8000 + 73
)

var (
	ErrClipboardBusy              = errors.New("clipboard is busy")
	ErrClipboardChanged           = errors.New("clipboard changed; new contents preserved")
	ErrClipboardClosed            = errors.New("clipboard owner is closed")
	winUser32                     = syscall.NewLazyDLL("user32.dll")
	winKernel32                   = syscall.NewLazyDLL("kernel32.dll")
	winOpenClipboard              = winUser32.NewProc("OpenClipboard")
	winCloseClipboard             = winUser32.NewProc("CloseClipboard")
	winEmptyClipboard             = winUser32.NewProc("EmptyClipboard")
	winSetClipboardData           = winUser32.NewProc("SetClipboardData")
	winGetClipboardData           = winUser32.NewProc("GetClipboardData")
	winGetClipboardSequenceNumber = winUser32.NewProc("GetClipboardSequenceNumber")
	winGetClipboardOwner          = winUser32.NewProc("GetClipboardOwner")
	winGetOpenClipboardWindow     = winUser32.NewProc("GetOpenClipboardWindow")
	winIsClipboardFormatAvailable = winUser32.NewProc("IsClipboardFormatAvailable")
	winRegisterClipboardFormat    = winUser32.NewProc("RegisterClipboardFormatW")
	winGlobalAlloc                = winKernel32.NewProc("GlobalAlloc")
	winGlobalLock                 = winKernel32.NewProc("GlobalLock")
	winGlobalUnlock               = winKernel32.NewProc("GlobalUnlock")
	winGlobalFree                 = winKernel32.NewProc("GlobalFree")
	winGlobalSize                 = winKernel32.NewProc("GlobalSize")
	winSetLastError               = winKernel32.NewProc("SetLastError")
	winGetModuleHandle            = winKernel32.NewProc("GetModuleHandleW")
	winRegisterClass              = winUser32.NewProc("RegisterClassExW")
	winCreateWindow               = winUser32.NewProc("CreateWindowExW")
	winDefWindowProc              = winUser32.NewProc("DefWindowProcW")
	winDestroyWindow              = winUser32.NewProc("DestroyWindow")
	winPostMessage                = winUser32.NewProc("PostMessageW")
	winPostQuitMessage            = winUser32.NewProc("PostQuitMessage")
	winGetMessage                 = winUser32.NewProc("GetMessageW")
	winTranslateMessage           = winUser32.NewProc("TranslateMessage")
	winDispatchMessage            = winUser32.NewProc("DispatchMessageW")
	winGetForegroundWindow        = winUser32.NewProc("GetForegroundWindow")
	winGetGUIThreadInfo           = winUser32.NewProc("GetGUIThreadInfo")
	winGetWindowThreadProcessID   = winUser32.NewProc("GetWindowThreadProcessId")
	winGetClassName               = winUser32.NewProc("GetClassNameW")
	winGetWindowLongPtr           = winUser32.NewProc("GetWindowLongPtrW")
	winGetWindowLong              = winUser32.NewProc("GetWindowLongW")
	winIsWindow                   = winUser32.NewProc("IsWindow")
	winIsWindowEnabled            = winUser32.NewProc("IsWindowEnabled")
	winSendInput                  = winUser32.NewProc("SendInput")
	winGetAsyncKeyState           = winUser32.NewProc("GetAsyncKeyState")
	winSendMessageTimeout         = winUser32.NewProc("SendMessageTimeoutW")
	winOle32                      = syscall.NewLazyDLL("ole32.dll")
	winOleAut32                   = syscall.NewLazyDLL("oleaut32.dll")
	winCoInitializeEx             = winOle32.NewProc("CoInitializeEx")
	winCoUninitialize             = winOle32.NewProc("CoUninitialize")
	winCoCreateInstance           = winOle32.NewProc("CoCreateInstance")
	winVariantClear               = winOleAut32.NewProc("VariantClear")
	winSafeArrayGetDim            = winOleAut32.NewProc("SafeArrayGetDim")
	winSafeArrayGetLBound         = winOleAut32.NewProc("SafeArrayGetLBound")
	winSafeArrayGetUBound         = winOleAut32.NewProc("SafeArrayGetUBound")
	winSafeArrayGetElement        = winOleAut32.NewProc("SafeArrayGetElement")
	winSafeArrayDestroy           = winOleAut32.NewProc("SafeArrayDestroy")
	winSysStringLen               = winOleAut32.NewProc("SysStringLen")
	winSysFreeString              = winOleAut32.NewProc("SysFreeString")
	winClipboardOwners            sync.Map
	winClipboardCallback          = syscall.NewCallback(winClipboardWindowProc)
)

type ClipboardContent struct {
	Text             string
	Files            []string
	Marker           string
	DelayedText      bool
	IncludeText      bool
	ExpectedSequence *uint32
}

type RenderEvent struct {
	Format     uint32
	Sequence   uint32
	ReaderPID  uint32 // Zero means unknown; never infer the foreground PID.
	At         time.Time
	Succeeded  bool
	AllFormats bool
	OwnerLost  bool
}

type winOwnerRequest struct {
	run  func()
	done chan struct{}
}
type winOwnerMessage struct {
	HWND    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	X, Y    int32
	Private uint32
}
type winWindowClass struct {
	Size, Style                        uint32
	Proc                               uintptr
	ClassExtra, WindowExtra            int32
	Instance, Icon, Cursor, Background uintptr
	MenuName, ClassName                *uint16
	SmallIcon                          uintptr
}

type ClipboardOwner struct {
	hwnd         uintptr
	markerFormat uint32
	commands     chan winOwnerRequest
	done         chan struct{}
	events       chan RenderEvent
	closing      atomic.Bool
	// The fields below belong exclusively to the hidden window's OS thread.
	pendingText uintptr
	publishing  bool
	onRender    func(RenderEvent)
}

func winCallError(action string, err error) error {
	if err == nil || err == syscall.Errno(0) {
		return fmt.Errorf("%s failed", action)
	}
	return fmt.Errorf("%s: %w", action, err)
}

func NewClipboardOwner(onRender func(RenderEvent)) (*ClipboardOwner, error) {
	owner := &ClipboardOwner{commands: make(chan winOwnerRequest, 32), done: make(chan struct{}), events: make(chan RenderEvent, 32), onRender: onRender}
	ready := make(chan error, 1)
	go owner.run(ready)
	if err := <-ready; err != nil {
		return nil, err
	}
	go func() {
		for {
			select {
			case event := <-owner.events:
				if owner.onRender != nil {
					owner.onRender(event)
				}
			case <-owner.done:
				return
			}
		}
	}()
	return owner, nil
}

func (o *ClipboardOwner) run(ready chan<- error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	defer close(o.done)
	defer o.freePending()
	instance, _, _ := winGetModuleHandle.Call(0)
	className, _ := syscall.UTF16PtrFromString("LogoStudioClipboardOwnerV1")
	class := winWindowClass{Size: uint32(unsafe.Sizeof(winWindowClass{})), Proc: winClipboardCallback, Instance: instance, ClassName: className}
	atom, _, err := winRegisterClass.Call(uintptr(unsafe.Pointer(&class)))
	if atom == 0 && err != syscall.Errno(1410) {
		ready <- winCallError("register clipboard owner", err)
		return
	}
	hwnd, _, err := winCreateWindow.Call(0, uintptr(unsafe.Pointer(className)), 0, 0, 0, 0, 0, 0, ^uintptr(2), 0, instance, 0)
	if hwnd == 0 {
		ready <- winCallError("create clipboard owner", err)
		return
	}
	o.hwnd = hwnd
	winClipboardOwners.Store(hwnd, o)
	defer winClipboardOwners.Delete(hwnd)
	markerName, _ := syscall.UTF16PtrFromString("LogoStudio.Handoff.Marker.v1")
	format, _, err := winRegisterClipboardFormat.Call(uintptr(unsafe.Pointer(markerName)))
	if format == 0 {
		winDestroyWindow.Call(hwnd)
		ready <- winCallError("register clipboard marker", err)
		return
	}
	o.markerFormat = uint32(format)
	ready <- nil
	var message winOwnerMessage
	for {
		got, _, _ := winGetMessage.Call(uintptr(unsafe.Pointer(&message)), 0, 0, 0)
		if int32(got) <= 0 {
			return
		}
		winTranslateMessage.Call(uintptr(unsafe.Pointer(&message)))
		winDispatchMessage.Call(uintptr(unsafe.Pointer(&message)))
	}
}

func winClipboardWindowProc(hwnd, message, wparam, lparam uintptr) uintptr {
	value, ok := winClipboardOwners.Load(hwnd)
	if !ok {
		result, _, _ := winDefWindowProc.Call(hwnd, message, wparam, lparam)
		return result
	}
	owner := value.(*ClipboardOwner)
	switch uint32(message) {
	case winWMOwnerCommand:
		for {
			select {
			case command := <-owner.commands:
				command.run()
				close(command.done)
			default:
				return 0
			}
		}
	case winWMRenderFormat:
		owner.renderText(uint32(wparam), false)
		return 0
	case winWMRenderAllFormats:
		owner.renderAll()
		return 0
	case winWMDestroyClipboard:
		owner.freePending()
		if !owner.publishing {
			owner.emit(RenderEvent{Sequence: owner.Sequence(), At: time.Now(), OwnerLost: true})
		}
		return 0
	case 0x0010: // WM_CLOSE: materialize any delayed text before losing owner.
		owner.renderAll()
		winDestroyWindow.Call(hwnd)
		return 0
	case 0x0002: // WM_DESTROY
		winPostQuitMessage.Call(0)
		return 0
	}
	result, _, _ := winDefWindowProc.Call(hwnd, message, wparam, lparam)
	return result
}

func (o *ClipboardOwner) emit(event RenderEvent) {
	select {
	case o.events <- event:
	default: /* A missing observation must time out safely. */
	}
}
func (o *ClipboardOwner) freePending() {
	if o.pendingText != 0 {
		winGlobalFree.Call(o.pendingText)
		o.pendingText = 0
	}
}
func (o *ClipboardOwner) renderText(format uint32, all bool) {
	if format != CFUnicodeText || o.pendingText == 0 {
		return
	}
	// WM_RENDERFORMAT is called while the reader owns OpenClipboard. Do not
	// OpenClipboard here. Only satisfy the requested format, then notify.
	var readerPID uint32
	if !all {
		reader, _, _ := winGetOpenClipboardWindow.Call()
		if reader != 0 {
			winGetWindowThreadProcessID.Call(reader, uintptr(unsafe.Pointer(&readerPID)))
		}
	}
	handle := o.pendingText
	result, _, _ := winSetClipboardData.Call(uintptr(format), handle)
	succeeded := result != 0
	if succeeded {
		o.pendingText = 0
	} // Windows now owns this HGLOBAL.
	o.emit(RenderEvent{Format: format, Sequence: o.Sequence(), ReaderPID: readerPID, At: time.Now(), Succeeded: succeeded, AllFormats: all})
}
func (o *ClipboardOwner) renderAll() {
	if o.pendingText == 0 {
		return
	}
	if opened, _, _ := winOpenClipboard.Call(o.hwnd); opened == 0 {
		return
	}
	defer winCloseClipboard.Call()
	if owner, _, _ := winGetClipboardOwner.Call(); owner != o.hwnd {
		o.freePending()
		return
	}
	// Do not EmptyClipboard: preserve all existing formats.
	o.renderText(CFUnicodeText, true)
}
func (o *ClipboardOwner) execute(run func()) error {
	if o.closing.Load() {
		return ErrClipboardClosed
	}
	request := winOwnerRequest{run: run, done: make(chan struct{})}
	select {
	case o.commands <- request:
	case <-o.done:
		return ErrClipboardClosed
	}
	if posted, _, err := winPostMessage.Call(o.hwnd, winWMOwnerCommand, 0, 0); posted == 0 {
		return winCallError("notify clipboard owner", err)
	}
	select {
	case <-request.done:
		return nil
	case <-o.done:
		return ErrClipboardClosed
	}
}
func (o *ClipboardOwner) Sequence() uint32 {
	value, _, _ := winGetClipboardSequenceNumber.Call()
	return uint32(value)
}
func (o *ClipboardOwner) MarkerFormat() uint32 { return o.markerFormat }
func (o *ClipboardOwner) Close() {
	if !o.closing.CompareAndSwap(false, true) {
		<-o.done
		return
	}
	winPostMessage.Call(o.hwnd, 0x0010, 0, 0)
	<-o.done
}

func winUTF16Bytes(value string) ([]byte, error) {
	if !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
		return nil, errors.New("invalid clipboard text")
	}
	units := utf16.Encode([]rune(value))
	if len(units) > 120000 {
		return nil, errors.New("clipboard text is too long")
	}
	result := make([]byte, 2*(len(units)+1))
	for index, unit := range units {
		binary.LittleEndian.PutUint16(result[index*2:], unit)
	}
	return result, nil
}
func winDropFilesBytes(files []string) ([]byte, error) {
	if len(files) == 0 || len(files) > 32 {
		return nil, errors.New("invalid clipboard file count")
	}
	var units []uint16
	for _, name := range files {
		if !filepath.IsAbs(name) || strings.ContainsRune(name, 0) || !utf8.ValidString(name) {
			return nil, errors.New("clipboard files require absolute Unicode paths")
		}
		units = append(units, utf16.Encode([]rune(name))...)
		units = append(units, 0)
	}
	units = append(units, 0)
	// DROPFILES is 20 bytes on both Win32 and Win64. fWide=TRUE and the list
	// uses double-NUL terminated absolute UTF-16 paths.
	result := make([]byte, 20+len(units)*2)
	binary.LittleEndian.PutUint32(result, 20)
	binary.LittleEndian.PutUint32(result[16:], 1)
	for index, unit := range units {
		binary.LittleEndian.PutUint16(result[20+index*2:], unit)
	}
	return result, nil
}
func winAllocBytes(data []byte) (uintptr, error) {
	handle, _, err := winGlobalAlloc.Call(winGMEMMoveable, uintptr(len(data)))
	if handle == 0 {
		return 0, winCallError("allocate clipboard memory", err)
	}
	pointer, _, err := winGlobalLock.Call(handle)
	if pointer == 0 {
		winGlobalFree.Call(handle)
		return 0, winCallError("lock clipboard memory", err)
	}
	copy(unsafe.Slice((*byte)(unsafe.Pointer(pointer)), len(data)), data)
	winGlobalUnlock.Call(handle)
	return handle, nil
}

func (o *ClipboardOwner) Publish(content ClipboardContent) (uint32, error) {
	includeText := content.Text != "" || content.DelayedText || content.IncludeText
	if !includeText && len(content.Files) == 0 {
		return 0, errors.New("empty clipboard payload")
	}
	var text, files, marker []byte
	var err error
	if includeText {
		text, err = winUTF16Bytes(content.Text)
		if err != nil {
			return 0, err
		}
	}
	if len(content.Files) > 0 {
		files, err = winDropFilesBytes(content.Files)
		if err != nil {
			return 0, err
		}
	}
	if content.Marker != "" {
		marker, err = winUTF16Bytes(content.Marker)
		if err != nil || len(marker) > 8192 {
			return 0, errors.New("invalid clipboard marker")
		}
	}
	var expected uint32
	hasExpected := content.ExpectedSequence != nil
	if hasExpected {
		expected = *content.ExpectedSequence
	}
	var sequence uint32
	var operationErr error
	dispatchErr := o.execute(func() {
		handles := make(map[uint32]uintptr)
		defer func() {
			for _, handle := range handles {
				if handle != 0 {
					winGlobalFree.Call(handle)
				}
			}
		}()
		for format, data := range map[uint32][]byte{CFUnicodeText: text, CFHDrop: files, o.markerFormat: marker} {
			if len(data) == 0 {
				continue
			}
			handle, allocationErr := winAllocBytes(data)
			if allocationErr != nil {
				operationErr = allocationErr
				return
			}
			handles[format] = handle
		}
		if opened, _, _ := winOpenClipboard.Call(o.hwnd); opened == 0 {
			operationErr = ErrClipboardBusy
			return
		}
		defer winCloseClipboard.Call()
		// CAS is checked only after OpenClipboard acquired its exclusive lock.
		// Error return sequence remains 0 unless we actually emptied our copy.
		if hasExpected && o.Sequence() != expected {
			operationErr = ErrClipboardChanged
			return
		}
		o.publishing = true
		defer func() { o.publishing = false }()
		if emptied, _, err := winEmptyClipboard.Call(); emptied == 0 {
			operationErr = winCallError("empty clipboard", err)
			return
		}
		sequence = o.Sequence()
		o.freePending()
		formats := []uint32{o.markerFormat, CFUnicodeText, CFHDrop}
		for _, format := range formats {
			handle := handles[format]
			if handle == 0 {
				continue
			}
			if format == CFUnicodeText && content.DelayedText {
				winSetLastError.Call(0)
				result, _, callErr := winSetClipboardData.Call(uintptr(format), 0)
				available, _, _ := winIsClipboardFormatAvailable.Call(uintptr(format))
				if result == 0 && available == 0 {
					operationErr = winCallError("advertise delayed text", callErr)
					sequence = o.Sequence()
					return
				}
				o.pendingText = handle
				handles[format] = 0
			} else {
				if result, _, err := winSetClipboardData.Call(uintptr(format), handle); result == 0 {
					operationErr = winCallError("write clipboard format", err)
					sequence = o.Sequence()
					return
				}
				handles[format] = 0 // SetClipboardData transferred ownership.
			}
			sequence = o.Sequence()
		}
	})
	if dispatchErr != nil {
		return sequence, dispatchErr
	}
	return sequence, operationErr
}

func (o *ClipboardOwner) ReadMarker(expected uint32) (string, error) {
	var marker string
	var operationErr error
	dispatchErr := o.execute(func() {
		if opened, _, _ := winOpenClipboard.Call(o.hwnd); opened == 0 {
			operationErr = ErrClipboardBusy
			return
		}
		defer winCloseClipboard.Call()
		if o.Sequence() != expected {
			operationErr = ErrClipboardChanged
			return
		}
		handle, _, _ := winGetClipboardData.Call(uintptr(o.markerFormat))
		if handle == 0 {
			operationErr = errors.New("handoff marker missing")
			return
		}
		size, _, _ := winGlobalSize.Call(handle)
		if size < 2 || size > 8192 || size%2 != 0 {
			operationErr = errors.New("invalid handoff marker")
			return
		}
		pointer, _, _ := winGlobalLock.Call(handle)
		if pointer == 0 {
			operationErr = errors.New("unreadable handoff marker")
			return
		}
		defer winGlobalUnlock.Call(handle)
		marker = syscall.UTF16ToString(unsafe.Slice((*uint16)(unsafe.Pointer(pointer)), int(size/2)))
	})
	if dispatchErr != nil {
		return "", dispatchErr
	}
	return marker, operationErr
}

type FocusSnapshot struct {
	HWND          uintptr
	PID           uint32
	FocusHWND     uintptr
	KnownEditable bool
	PasswordStyle bool
	SecureUnknown bool
	ClassName     string // Control class only; never a window title or customer text.
	UIARuntimeID  string
	UIA           bool
	ValueReadable bool
	Empty         bool
}
type winGUIThreadInfo struct {
	Size, Flags                                        uint32
	Active, Focus, Capture, MenuOwner, MoveSize, Caret uintptr
	Left, Top, Right, Bottom                           int32
}

func captureNativeIdentity() (FocusSnapshot, error) {
	var result FocusSnapshot
	hwnd, _, _ := winGetForegroundWindow.Call()
	if hwnd == 0 {
		return result, errors.New("no foreground window")
	}
	result.HWND = hwnd
	thread, _, _ := winGetWindowThreadProcessID.Call(hwnd, uintptr(unsafe.Pointer(&result.PID)))
	info := winGUIThreadInfo{Size: uint32(unsafe.Sizeof(winGUIThreadInfo{}))}
	if ok, _, err := winGetGUIThreadInfo.Call(thread, uintptr(unsafe.Pointer(&info))); ok == 0 {
		return result, winCallError("read input focus", err)
	}
	if info.Focus == 0 {
		return result, errors.New("no focused input control")
	}
	result.FocusHWND = info.Focus
	var focusedPID uint32
	winGetWindowThreadProcessID.Call(info.Focus, uintptr(unsafe.Pointer(&focusedPID)))
	if focusedPID != result.PID {
		return result, errors.New("input process changed")
	}
	return result, nil
}

func captureNativeFocus() (FocusSnapshot, error) {
	result, err := captureNativeIdentity()
	if err != nil {
		return result, err
	}
	var class [256]uint16
	if count, _, _ := winGetClassName.Call(result.FocusHWND, uintptr(unsafe.Pointer(&class[0])), uintptr(len(class))); count > 0 {
		result.ClassName = syscall.UTF16ToString(class[:])
	}
	getStyle := winGetWindowLongPtr
	if getStyle.Find() != nil {
		getStyle = winGetWindowLong
	}
	style, _, _ := getStyle.Call(result.FocusHWND, ^uintptr(15))
	name := strings.ToLower(result.ClassName)
	classicEdit := name == "edit" || strings.HasPrefix(name, "richedit")
	result.PasswordStyle = classicEdit && style&0x20 != 0
	if classicEdit {
		// A masked Edit can also be configured without the ES_PASSWORD style.
		var mask uintptr
		if ok, _, _ := winSendMessageTimeout.Call(result.FocusHWND, 0x00d2, 0, 0, 0x0002, 100, uintptr(unsafe.Pointer(&mask))); ok == 0 {
			result.SecureUnknown = true
			return result, nil
		}
		result.PasswordStyle = result.PasswordStyle || mask != 0
		if !result.PasswordStyle {
			var length uintptr
			if ok, _, _ := winSendMessageTimeout.Call(result.FocusHWND, 0x000e, 0, 0, 0x0002, 100, uintptr(unsafe.Pointer(&length))); ok != 0 {
				result.ValueReadable, result.Empty = true, length == 0
			}
		}
	}
	enabled, _, _ := winIsWindowEnabled.Call(result.FocusHWND)
	result.KnownEditable = classicEdit && style&0x800 == 0 && !result.PasswordStyle && enabled != 0
	result.SecureUnknown = !classicEdit
	return result, nil
}
func CaptureFocus() (FocusSnapshot, error) {
	native, err := captureNativeFocus()
	if err != nil || native.PasswordStyle {
		return native, err
	}
	// Native controls have an explicit Edit/RichEdit security model. Custom
	// controls must positively expose the same facts through public UIA.
	if !native.SecureUnknown {
		return native, nil
	}
	err = winWithFocusedUIA(native, func(element uintptr) error {
		id, readErr := winUIARuntimeID(element)
		if readErr != nil {
			return readErr
		}
		native.UIARuntimeID, native.UIA = id, true
		_, empty, readErr := winUIAEditorText(element, true)
		if readErr != nil {
			return readErr
		}
		native.ValueReadable, native.Empty = true, empty
		native.KnownEditable, native.SecureUnknown = true, false
		return nil
	})
	if err != nil {
		// Unknown providers remain available for ordinary system paste only.
		return native, nil
	}
	if !SameNativeFocus(native) {
		return FocusSnapshot{}, errors.New("focus changed while checking editor")
	}
	return native, nil
}
func SameNativeFocus(expected FocusSnapshot) bool {
	current, err := captureNativeIdentity()
	return err == nil && current.HWND == expected.HWND && current.PID == expected.PID && current.FocusHWND == expected.FocusHWND
}
func SameFocus(expected FocusSnapshot) bool {
	current, err := CaptureFocus()
	return err == nil && current.HWND == expected.HWND && current.PID == expected.PID && current.FocusHWND == expected.FocusHWND &&
		current.KnownEditable && !current.PasswordStyle && !current.SecureUnknown && current.UIARuntimeID == expected.UIARuntimeID
}

// The following COM declarations use the public UIAutomationClient.h ABI.
// The focused element and its patterns are inspected with read-only UIA calls.
type winGUID struct {
	D1     uint32
	D2, D3 uint16
	D4     [8]byte
}
type winVariant struct {
	Type     uint16
	Reserved [3]uint16
	Data     [2]uintptr
}

// Keep Go output buffers alive at the callsite across the COM invocation.
//
//go:uintptrescapes
func winCOMCall(object uintptr, slot int, arguments ...uintptr) uintptr {
	vtable := *(*uintptr)(unsafe.Pointer(object))
	method := *(*uintptr)(unsafe.Pointer(vtable + uintptr(slot)*unsafe.Sizeof(uintptr(0))))
	args := append([]uintptr{object}, arguments...)
	result, _, _ := syscall.SyscallN(method, args...)
	return result
}
func winHRESULTFailed(value uintptr) bool { return int32(uint32(value)) < 0 }

func winWithFocusedUIA(expected FocusSnapshot, inspect func(uintptr) error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := winCoInitializeEx.Call(0, 0) // COINIT_MULTITHREADED.
	if winHRESULTFailed(hr) {
		return errors.New("UI Automation apartment unavailable")
	}
	defer winCoUninitialize.Call()
	clsid := winGUID{0xff48dba4, 0x60ef, 0x4201, [8]byte{0xaa, 0x87, 0x54, 0x10, 0x3e, 0xef, 0x59, 0x4e}}
	iid := winGUID{0x30cbe57d, 0xd9d0, 0x452a, [8]byte{0xab, 0x13, 0x7a, 0xc5, 0xac, 0x48, 0x25, 0xee}}
	var automation uintptr
	hr, _, _ = winCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsid)), 0, 1, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&automation)))
	if winHRESULTFailed(hr) || automation == 0 {
		return errors.New("UI Automation unavailable")
	}
	defer winCOMCall(automation, 2)
	var element uintptr
	if winHRESULTFailed(winCOMCall(automation, 8, uintptr(unsafe.Pointer(&element)))) || element == 0 {
		return errors.New("focused automation element unavailable")
	}
	defer winCOMCall(element, 2)
	pid, err := winUIAInt(element, 30002)
	if err != nil || uint32(pid) != expected.PID || !SameNativeFocus(expected) {
		return errors.New("focused automation process changed")
	}
	control, err := winUIAInt(element, 30003)
	if err != nil || (control != 50004 && control != 50030) {
		return errors.New("focused automation element is not an editor")
	}
	for _, property := range []uint32{30008, 30009, 30010} {
		value, err := winUIABool(element, property)
		if err != nil || !value {
			return errors.New("focused editor capabilities are unverified")
		}
	}
	password, err := winUIABool(element, 30019)
	if err != nil || password {
		return errors.New("password or unverified editor refused")
	}
	if expected.UIA {
		id, err := winUIARuntimeID(element)
		if err != nil || id == "" || id != expected.UIARuntimeID {
			return errors.New("focused automation editor changed")
		}
	}
	if err := inspect(element); err != nil {
		return err
	}
	if !SameNativeFocus(expected) {
		return errors.New("focus changed during editor inspection")
	}
	return nil
}
func winUIAProperty(element uintptr, property uint32) (winVariant, error) {
	var value winVariant
	// ignoreDefaultValue=TRUE prevents unsupported IsPassword/IsReadOnly
	// from masquerading as a safe false value.
	hr := winCOMCall(element, 11, uintptr(property), 1, uintptr(unsafe.Pointer(&value)))
	if winHRESULTFailed(hr) {
		winVariantClear.Call(uintptr(unsafe.Pointer(&value)))
		return winVariant{}, errors.New("automation property unavailable")
	}
	return value, nil
}
func winUIABool(element uintptr, property uint32) (bool, error) {
	value, err := winUIAProperty(element, property)
	if err != nil {
		return false, err
	}
	defer winVariantClear.Call(uintptr(unsafe.Pointer(&value)))
	if value.Type != 11 {
		return false, errors.New("automation boolean unsupported")
	}
	return uint16(value.Data[0]) != 0, nil
}
func winUIAInt(element uintptr, property uint32) (int32, error) {
	value, err := winUIAProperty(element, property)
	if err != nil {
		return 0, err
	}
	defer winVariantClear.Call(uintptr(unsafe.Pointer(&value)))
	if value.Type != 3 {
		return 0, errors.New("automation integer unsupported")
	}
	return int32(uint32(value.Data[0])), nil
}
func winUIAString(element uintptr, property uint32) (string, error) {
	value, err := winUIAProperty(element, property)
	if err != nil {
		return "", err
	}
	defer winVariantClear.Call(uintptr(unsafe.Pointer(&value)))
	if value.Type != 8 {
		return "", errors.New("automation value unsupported")
	}
	return winReadBSTR(value.Data[0])
}

func winReadBSTR(value uintptr) (string, error) {
	if value == 0 {
		return "", nil
	}
	length, _, _ := winSysStringLen.Call(value)
	if length > 120000 {
		return "", errors.New("automation value exceeds inspection limit")
	}
	return string(utf16.Decode(unsafe.Slice((*uint16)(unsafe.Pointer(value)), int(length)))), nil
}

// Some rich composers expose IUIAutomationTextPattern without ValuePattern.
// Verify writable state on the actual document range before reading its text.
func winUIAEditorText(element uintptr, checkEmpty bool) (string, bool, error) {
	valuePattern, _ := winUIABool(element, 30043) // IsValuePatternAvailable.
	if valuePattern {
		readOnly, err := winUIABool(element, 30046) // Value.IsReadOnly.
		if err == nil && readOnly {
			return "", false, errors.New("read-only editor refused")
		}
		if err == nil {
			text, err := winUIAString(element, 30045) // Value.Value.
			if err == nil {
				return text, text == "", nil
			}
		}
	}
	var pattern uintptr
	const (
		elementGetCurrentPatternAs = 14
		textPattern                = 10014
		textDocumentRange          = 7
		rangeAttributeValue        = 9
		rangeGetText               = 12
		rangeGetChildren           = 20
		isReadOnlyAttribute        = 40015
		elementArrayLength         = 3
	)
	iid := winGUID{0x32eba289, 0x3583, 0x42c9, [8]byte{0x9c, 0x59, 0x3b, 0x6d, 0x9a, 0x1e, 0x9b, 0x6a}}
	if hr := winCOMCall(element, elementGetCurrentPatternAs, textPattern, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&pattern))); winHRESULTFailed(hr) || pattern == 0 {
		return "", false, errors.New("editor text pattern unavailable")
	}
	defer winCOMCall(pattern, 2)
	var textRange uintptr
	if hr := winCOMCall(pattern, textDocumentRange, uintptr(unsafe.Pointer(&textRange))); winHRESULTFailed(hr) || textRange == 0 {
		return "", false, errors.New("editor text range unavailable")
	}
	defer winCOMCall(textRange, 2)

	var readOnly winVariant
	hr := winCOMCall(textRange, rangeAttributeValue, isReadOnlyAttribute, uintptr(unsafe.Pointer(&readOnly)))
	writable := !winHRESULTFailed(hr) && readOnly.Type == 11 && uint16(readOnly.Data[0]) == 0
	winVariantClear.Call(uintptr(unsafe.Pointer(&readOnly)))
	if !writable {
		return "", false, errors.New("editable text range is unverified")
	}

	var value uintptr
	// UIA requires a signed length; this bound exceeds the API's order text limit.
	hr = winCOMCall(textRange, rangeGetText, 120000, uintptr(unsafe.Pointer(&value)))
	defer winSysFreeString.Call(value)
	if winHRESULTFailed(hr) {
		return "", false, errors.New("editor text unavailable")
	}
	text, err := winReadBSTR(value)
	if err != nil || !checkEmpty || !blankTextPatternDocument(text, 0) {
		return text, false, err
	}

	// A TextPattern range can have file or image children with no text.
	var children uintptr
	if hr := winCOMCall(textRange, rangeGetChildren, uintptr(unsafe.Pointer(&children))); winHRESULTFailed(hr) || children == 0 {
		return "", false, errors.New("editor attachments are unverified")
	}
	defer winCOMCall(children, 2)
	var count int32
	if hr := winCOMCall(children, elementArrayLength, uintptr(unsafe.Pointer(&count))); winHRESULTFailed(hr) {
		return "", false, errors.New("editor attachment count unavailable")
	}
	return text, blankTextPatternDocument(text, count), nil
}
func winUIARuntimeID(element uintptr) (string, error) {
	var array uintptr
	if winHRESULTFailed(winCOMCall(element, 4, uintptr(unsafe.Pointer(&array)))) || array == 0 {
		return "", errors.New("automation identity unavailable")
	}
	defer winSafeArrayDestroy.Call(array)
	if dimensions, _, _ := winSafeArrayGetDim.Call(array); dimensions != 1 {
		return "", errors.New("invalid automation identity")
	}
	var lower, upper int32
	if hr, _, _ := winSafeArrayGetLBound.Call(array, 1, uintptr(unsafe.Pointer(&lower))); winHRESULTFailed(hr) {
		return "", errors.New("unreadable automation identity")
	}
	if hr, _, _ := winSafeArrayGetUBound.Call(array, 1, uintptr(unsafe.Pointer(&upper))); winHRESULTFailed(hr) {
		return "", errors.New("unreadable automation identity")
	}
	if upper < lower || int64(upper)-int64(lower) >= 64 {
		return "", errors.New("invalid automation identity length")
	}
	parts := make([]string, 0, int(upper-lower+1))
	for index := lower; index <= upper; index++ {
		var value int32
		if hr, _, _ := winSafeArrayGetElement.Call(array, uintptr(unsafe.Pointer(&index)), uintptr(unsafe.Pointer(&value))); winHRESULTFailed(hr) {
			return "", errors.New("unreadable automation identity")
		}
		parts = append(parts, strconv.FormatInt(int64(value), 10))
	}
	return strings.Join(parts, ":"), nil
}

// FocusedValueContains verifies that the paste produced the expected draft
// text, without returning or logging any UIA content.
func FocusedValueContains(expected FocusSnapshot, text string) (bool, error) {
	if text == "" || expected.PasswordStyle || expected.SecureUnknown || !expected.KnownEditable {
		return false, errors.New("unsafe or empty value comparison")
	}
	matched := false
	err := winWithFocusedUIA(expected, func(element uintptr) error {
		value, _, err := winUIAEditorText(element, false)
		if err != nil {
			return err
		}
		matched = pastedOrderTextMatches(value, text)
		return nil
	})
	return matched, err
}
func winHeld(key uintptr) bool {
	value, _, _ := winGetAsyncKeyState.Call(key)
	return value&0x8000 != 0
}
func SendPaste(expected FocusSnapshot, tag uintptr) error {
	if !expected.KnownEditable || expected.PasswordStyle || expected.SecureUnknown || !SameFocus(expected) {
		return errors.New("paste focus changed or is not a verified safe editor")
	}
	for _, key := range []uintptr{0x11, 0xa2, 0xa3, 0x10, 0x12, 0x5b, 0x5c, 0x56} {
		if winHeld(key) {
			return errors.New("physical modifier or paste key is still down")
		}
	}
	// INPUT is 40 bytes on Win64 and 28 bytes on Win32. KEYBDINPUT's
	// dwExtraInfo lies at offset 24 / 16; the union starts at offset 8 / 4.
	inputSize, unionOffset, extraOffset := 28, 4, 16
	if unsafe.Sizeof(uintptr(0)) == 8 {
		inputSize, unionOffset, extraOffset = 40, 8, 24
	}
	data := make([]byte, inputSize*4)
	keys := []uint16{0x11, 0x56, 0x56, 0x11}
	for index, key := range keys {
		entry := data[index*inputSize:]
		binary.LittleEndian.PutUint32(entry, 1)
		binary.LittleEndian.PutUint16(entry[unionOffset:], key)
		if index >= 2 {
			binary.LittleEndian.PutUint32(entry[unionOffset+4:], 2)
		}
		if unsafe.Sizeof(uintptr(0)) == 8 {
			binary.LittleEndian.PutUint64(entry[extraOffset:], uint64(tag))
		} else {
			binary.LittleEndian.PutUint32(entry[extraOffset:], uint32(tag))
		}
	}
	// No foreground activation, AttachThreadInput, Return, Enter or Send action.
	if !SameNativeFocus(expected) {
		return errors.New("paste focus changed")
	}
	sent, _, err := winSendInput.Call(4, uintptr(unsafe.Pointer(&data[0])), uintptr(inputSize))
	if sent != 4 {
		return winCallError("paste input was blocked (possibly UIPI/elevated target)", err)
	}
	return nil
}
