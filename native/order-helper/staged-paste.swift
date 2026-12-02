import AppKit
import ApplicationServices
import Foundation

enum StagedPasteError: Error { case permissionRequired, unavailable, invalidPacket }

// Pure predicates are also exercised without opening General, an event tap,
// an accessibility application, or another application's UI.
struct StagedPasteRules {
    static func chord(key: Int64, command: Bool, shift: Bool, option: Bool, control: Bool) -> Bool {
        key == 9 && command && !shift && !option && !control
    }
    static func safeEditor(role: String, subrole: String, enabled: Bool, writable: Bool, value: String?, childCount: Int?,
                           range: CFRange?, count: Int?, modal: Bool) -> Bool {
        guard [kAXTextAreaRole, kAXTextFieldRole].contains(role), subrole != kAXSecureTextFieldSubrole,
              enabled, writable, !modal, value == "", childCount == 0,
              let range, range.location == 0, range.length == 0 else { return false }
        return count == nil || count == 0
    }
    static func firstText(_ actual: String, expected: String) -> Bool { actual == expected }
    static func twoAttachments(_ actual: String, expected: String) -> Bool {
        guard actual.hasPrefix(expected) else { return false }
        let suffix = String(actual.dropFirst(expected.count))
        return ["\u{fffc}\u{fffc}", "[未知][未知]"].contains(suffix.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    static func mayPostFiles(confirmed: Bool, vUp: Bool, commandUp: Bool, sameFocus: Bool,
                             ownsClipboard: Bool, interrupted: Bool) -> Bool {
        confirmed && vUp && commandUp && sameFocus && ownsClipboard && !interrupted
    }
}

private func stagedAXValue(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success ? result : nil
}
private func stagedAXString(_ element: AXUIElement, _ name: String) -> String? { stagedAXValue(element, name) as? String }
private func stagedAXElement(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let result = stagedAXValue(element, name), CFGetTypeID(result) == AXUIElementGetTypeID() else { return nil }
    return result as! AXUIElement
}
private func stagedAXEqual(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool {
    guard let a, let b else { return false }; return CFEqual(a, b)
}
private func stagedAXChildren(_ element: AXUIElement) -> [AXUIElement]? {
    stagedAXValue(element, kAXChildrenAttribute) as? [AXUIElement]
}
private func stagedAXRange(_ element: AXUIElement) -> CFRange? {
    guard let raw = stagedAXValue(element, kAXSelectedTextRangeAttribute), CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    let value = raw as! AXValue
    guard AXValueGetType(value) == .cfRange else { return nil }
    var result = CFRange(); return AXValueGetValue(value, .cfRange, &result) ? result : nil
}
private func stagedAXWritable(_ element: AXUIElement) -> Bool {
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success && settable.boolValue
}
private func stagedLabels(_ node: AXUIElement) -> [String] {
    [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXIdentifierAttribute].compactMap { stagedAXString(node, $0) }
}

private struct StagedPasteContext {
    let pid: pid_t
    let app: AXUIElement
    let window: AXUIElement
    let editor: AXUIElement
    let windowTitle: String?
    // WeCom reuses an editor between chats. Its observed stable header is
    // guarded in addition to the native window/editor identity.
    let chatHeader: AXUIElement?
    let chatTitle: String?
    let chatBranch: AXUIElement?
    let chatContainer: AXUIElement?

    static func captureEmpty() -> StagedPasteContext? {
        guard let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != getpid() else { return nil }
        let app = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.06)
        guard let window = stagedAXElement(app, kAXFocusedWindowAttribute),
              stagedAXString(window, kAXSubroleAttribute) == kAXStandardWindowSubrole,
              (stagedAXValue(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty,
              let editor = stagedAXElement(app, kAXFocusedUIElementAttribute) else { return nil }
        AXUIElementSetMessagingTimeout(editor, 0.06)
        guard [kAXTextAreaRole, kAXTextFieldRole].contains(stagedAXString(editor, kAXRoleAttribute) ?? ""),
              stagedAXString(editor, kAXSubroleAttribute) != kAXSecureTextFieldSubrole,
              (stagedAXValue(editor, "AXProtectedContent") as? NSNumber)?.boolValue != true else { return nil }
        var parent: AXUIElement? = editor, reachedWindow = false, modal = false
        for _ in 0..<24 {
            guard let node = parent else { break }
            let role = stagedAXString(node, kAXRoleAttribute), subrole = stagedAXString(node, kAXSubroleAttribute)
            if (stagedAXValue(node, "AXModal") as? NSNumber)?.boolValue == true || role == kAXSheetRole || subrole == kAXDialogSubrole { modal = true }
            if stagedAXEqual(node, window) { reachedWindow = true; break }
            parent = stagedAXElement(node, kAXParentAttribute)
        }
        guard reachedWindow,
              StagedPasteRules.safeEditor(role: stagedAXString(editor, kAXRoleAttribute) ?? "", subrole: stagedAXString(editor, kAXSubroleAttribute) ?? "",
                                         enabled: (stagedAXValue(editor, kAXEnabledAttribute) as? NSNumber)?.boolValue == true,
                                         writable: stagedAXWritable(editor),
                                         value: stagedAXString(editor, kAXValueAttribute), childCount: stagedAXChildren(editor)?.count,
                                         range: stagedAXRange(editor), count: (stagedAXValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue, modal: modal),
              (stagedAXValue(editor, "AXProtectedContent") as? NSNumber)?.boolValue != true else { return nil }
        var header: AXUIElement?, title: String?, branch: AXUIElement?, container: AXUIElement?
        if front.bundleIdentifier == "com.tencent.WeWorkMac" {
            // Only the two raw AX wrapper layouts observed on WeCom 5.0.13
            // are accepted; a note, member sidebar or dialog is not a composer.
            guard let scroll = stagedAXElement(editor, kAXParentAttribute), stagedAXString(scroll, kAXRoleAttribute) == kAXScrollAreaRole,
                  let group = stagedAXElement(scroll, kAXParentAttribute), stagedAXString(group, kAXRoleAttribute) == kAXSplitGroupRole,
                  let siblings = stagedAXChildren(group), let index = siblings.firstIndex(where: { stagedAXEqual($0, scroll) }), index > 0, index + 1 < siblings.count,
                  stagedAXString(siblings[index - 1], kAXRoleAttribute) == kAXSplitterRole,
                  stagedAXString(siblings[index + 1], kAXRoleAttribute) == kAXButtonRole,
                  stagedLabels(siblings[index + 1]).contains("表情"),
                  siblings[..<index].contains(where: { node in stagedAXString(node, kAXRoleAttribute) == kAXScrollAreaRole && stagedAXChildren(node)?.contains(where: { stagedAXString($0, kAXRoleAttribute) == kAXTableRole }) == true }),
                  siblings.contains(where: { stagedAXString($0, kAXRoleAttribute) == kAXButtonRole && stagedLabels($0).contains("查找聊天记录") }),
                  var outer = stagedAXElement(group, kAXParentAttribute), let immediate = stagedAXChildren(outer),
                  let immediateIndex = immediate.firstIndex(where: { stagedAXEqual($0, group) }) else { return nil }
            var currentBranch = group
            if immediateIndex == 0 {
                let roles = immediate.map { stagedAXString($0, kAXRoleAttribute) ?? "" }
                guard roles == [kAXSplitGroupRole] || roles == [kAXSplitGroupRole, kAXSplitterRole, kAXScrollAreaRole],
                      let next = stagedAXElement(outer, kAXParentAttribute) else { return nil }
                currentBranch = outer; outer = next
            }
            guard let children = stagedAXChildren(outer), let groupIndex = children.firstIndex(where: { stagedAXEqual($0, currentBranch) }), groupIndex > 0 else { return nil }
            for i in (0..<groupIndex).reversed() {
                let candidate = children[i], role = stagedAXString(candidate, kAXRoleAttribute), value = stagedAXString(candidate, kAXValueAttribute)
                if role == kAXStaticTextRole && stagedLabels(candidate).contains("文件传输助手") {
                    header = candidate; title = "文件传输助手"; break
                }
                if role == kAXTextFieldRole, let value, !value.isEmpty, value.count <= 200, i > 0,
                   stagedAXString(children[i - 1], kAXRoleAttribute) == kAXButtonRole,
                   stagedLabels(children[i - 1]).contains("添加群成员") {
                    header = candidate; title = value; break
                }
            }
            guard header != nil else { return nil }
            branch = currentBranch; container = outer
        }
        let result = StagedPasteContext(pid: front.processIdentifier, app: app, window: window, editor: editor,
                                        windowTitle: stagedAXString(window, kAXTitleAttribute), chatHeader: header, chatTitle: title,
                                        chatBranch: branch, chatContainer: container)
        return result.sameFocus() ? result : nil
    }
    func sameFocus() -> Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
              stagedAXEqual(stagedAXElement(app, kAXFocusedWindowAttribute), window),
              stagedAXEqual(stagedAXElement(app, kAXFocusedUIElementAttribute), editor),
              stagedAXString(editor, kAXSubroleAttribute) != kAXSecureTextFieldSubrole,
              (stagedAXValue(editor, "AXProtectedContent") as? NSNumber)?.boolValue != true,
              (stagedAXValue(editor, kAXEnabledAttribute) as? NSNumber)?.boolValue == true,
              stagedAXString(window, kAXTitleAttribute) == windowTitle,
              (stagedAXValue(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty else { return false }
        if let chatHeader, let chatTitle, let chatBranch, let chatContainer {
            guard stagedAXEqual(stagedAXElement(chatBranch, kAXParentAttribute), chatContainer),
                  stagedAXChildren(chatContainer)?.contains(where: { stagedAXEqual($0, chatHeader) }) == true,
                  stagedLabels(chatHeader).contains(chatTitle) else { return false }
        }
        return true
    }
    func textValue() -> String? {
        guard sameFocus(), let value = stagedAXString(editor, kAXValueAttribute) else { return nil }
        if let count = stagedAXValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber,
           count.intValue != value.utf16.count,
           count.intValue != value.replacingOccurrences(of: "[未知]", with: "\u{fffc}").utf16.count { return nil }
        return value
    }
    func stillEmpty() -> Bool {
        guard sameFocus(), stagedAXString(editor, kAXValueAttribute) == "", stagedAXChildren(editor)?.isEmpty == true,
              let range = stagedAXRange(editor), range.location == 0, range.length == 0 else { return false }
        return ((stagedAXValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue ?? 0) == 0
    }
    func selectionAtEnd(_ text: String) -> Bool {
        guard let range = stagedAXRange(editor) else { return false }
        return range.location == text.utf16.count && range.length == 0
    }
}

private struct StagedBoardItem { let data: [(NSPasteboard.PasteboardType, Data)] }
private final class StagedPasteSession {
    let id = UUID()
    let text: String
    let files: [URL]
    let board: NSPasteboard
    let original: [StagedBoardItem]
    let expires = ProcessInfo.processInfo.systemUptime + 60
    var count: Int
    var started: Double?
    var confirmed: Double?
    var filesPosted: Double?
    var context: StagedPasteContext?
    var vUp = false
    var commandUp = false
    init(text: String, files: [URL], board: NSPasteboard, original: [StagedBoardItem]) {
        self.text = text + "\n"; self.files = files; self.board = board; self.original = original; count = board.changeCount
    }
}

final class StagedPasteController {
    static let shared = StagedPasteController()
    private static let eventTag: Int64 = 0x4c535450
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var timer: Timer?
    private var sampleTimer: Timer?
    private let focusQueue = DispatchQueue(label: "studio.staged-paste.focus", qos: .userInitiated)
    private var sampling = false
    private var focusEpoch = 0
    private var cached: (StagedPasteContext, Double, Int)?
    private var active: StagedPasteSession?
    private var lastState = "idle"
    private var lastReason = "none"
    private var firstConfirmedMS: Double?
    private var fileGapMS: Double?

    func status() -> [String: Any] {
        var result: [String: Any] = ["state": lastState, "reason": lastReason,
                                   "accessibilityTrusted": AXIsProcessTrusted(), "eventPostingTrusted": CGPreflightPostEventAccess(),
                                   "armed": active != nil, "sent": false]
        if let firstConfirmedMS { result["firstTextConfirmedMs"] = firstConfirmedMS }
        if let fileGapMS { result["confirmedToFilesMs"] = fileGapMS }
        return result
    }
    func requestPermissions() {
        // Only a deliberate menu action opens Settings; copy/health never
        // asks for or changes permissions, launches a target, or activates it.
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
    }
    static func diagnostic() -> [String: Any] {
        var result: [String: Any] = ["readOnly": true, "accessibilityTrusted": AXIsProcessTrusted(), "eventPostingTrusted": CGPreflightPostEventAccess()]
        guard AXIsProcessTrusted() else { result["stage"] = "permission-required"; return result }
        guard let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != getpid() else { result["stage"] = "no-target"; return result }
        let app = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.06)
        guard let editor = stagedAXElement(app, kAXFocusedUIElementAttribute), let window = stagedAXElement(app, kAXFocusedWindowAttribute) else {
            result["stage"] = "focus-unreadable"; return result
        }
        func role(_ element: AXUIElement) -> String {
            let value = stagedAXString(element, kAXRoleAttribute) ?? ""
            return value.hasPrefix("AX") && value.count < 80 ? value : "unavailable"
        }
        let isSecure = stagedAXString(editor, kAXSubroleAttribute) == kAXSecureTextFieldSubrole || (stagedAXValue(editor, "AXProtectedContent") as? NSNumber)?.boolValue == true
        result["secureSubrole"] = isSecure
        guard !isSecure else { result["stage"] = "secure-editor-rejected"; return result }
        let text = stagedAXString(editor, kAXValueAttribute), range = stagedAXRange(editor), children = stagedAXChildren(editor)
        result["editorRole"] = role(editor); result["editorEnabled"] = (stagedAXValue(editor, kAXEnabledAttribute) as? NSNumber)?.boolValue == true
        result["valueWritable"] = stagedAXWritable(editor)
        result["valueReadable"] = text != nil; result["valueEmpty"] = text?.isEmpty == true
        result["childrenReadable"] = children != nil; result["childCount"] = children?.count ?? -1
        result["selectionReadable"] = range != nil; result["selectionZero"] = range?.location == 0 && range?.length == 0
        result["windowStandard"] = stagedAXString(window, kAXSubroleAttribute) == kAXStandardWindowSubrole
        result["wecom"] = front.bundleIdentifier == "com.tencent.WeWorkMac"
        var layers: [[String: Any]] = [], current = editor
        for depth in 0..<6 {
            guard let parent = stagedAXElement(current, kAXParentAttribute), let nodes = stagedAXChildren(parent) else { break }
            let candidates = nodes.enumerated().compactMap { index, node -> [String: Any]? in
                guard [kAXTextFieldRole, kAXStaticTextRole, kAXButtonRole].contains(role(node)) else { return nil }
                return ["index": index, "role": role(node), "nonemptyValue": stagedAXString(node, kAXValueAttribute)?.isEmpty == false,
                        "fileTransferLabel": stagedLabels(node).contains("文件传输助手"), "emojiLabel": stagedLabels(node).contains("表情"),
                        "historySearchLabel": stagedLabels(node).contains("查找聊天记录"), "addMembersLabel": stagedLabels(node).contains("添加群成员")]
            }
            layers.append(["depth": depth, "parentRole": role(parent), "childRoles": nodes.map(role),
                           "branchIndex": nodes.firstIndex(where: { stagedAXEqual($0, current) }) ?? -1, "semanticCandidates": candidates])
            if stagedAXEqual(parent, window) { break }; current = parent
        }
        result["layers"] = layers
        result["safeEmptyEditor"] = StagedPasteContext.captureEmpty() != nil
        result["stage"] = result["safeEmptyEditor"] as? Bool == true ? "layout-ok" : "empty-safe-editor-unverified"
        return result
    }
    func arm(orderText: String, files: [URL], clipboard: NSPasteboard) throws -> [String: Any] {
        cancel()
        guard Thread.isMainThread, !orderText.isEmpty, files.count == 2,
              files.allSatisfy({ $0.isFileURL && FileManager.default.fileExists(atPath: $0.path) }),
              clipboard.string(forType: .string) == orderText,
              (clipboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) == files,
              let items = clipboard.pasteboardItems else { throw StagedPasteError.invalidPacket }
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
            lastState = "permission-required"; lastReason = "accessibility"; throw StagedPasteError.permissionRequired
        }
        let before = clipboard.changeCount
        let snapshot = items.map { item in StagedBoardItem(data: item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }) }
        guard clipboard.changeCount == before, snapshot.allSatisfy({ !$0.data.isEmpty }) else { throw StagedPasteError.invalidPacket }
        let mask = [CGEventType.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]
            .reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        let callback: CGEventTapCallBack = { _, type, event, info in
            guard let info else { return Unmanaged.passUnretained(event) }
            return Unmanaged<StagedPasteController>.fromOpaque(info).takeUnretainedValue().handle(type, event)
        }
        guard let created = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                             eventsOfInterest: mask, callback: callback, userInfo: Unmanaged.passUnretained(self).toOpaque()),
              let runSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, created, 0) else {
            lastState = "unavailable"; lastReason = "event-tap-unavailable"; throw StagedPasteError.unavailable
        }
        tap = created; source = runSource
        active = StagedPasteSession(text: orderText, files: files, board: clipboard, original: snapshot)
        firstConfirmedMS = nil; fileGapMS = nil; lastState = "armed"; lastReason = "waiting-for-user-paste"
        CFRunLoopAddSource(CFRunLoopGetMain(), runSource, .commonModes)
        CGEvent.tapEnable(tap: created, enable: true)
        timer = Timer(timeInterval: 0.005, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer!, forMode: .common)
        sampleTimer = Timer(timeInterval: 0.045, repeats: true) { [weak self] _ in self?.sampleFocus() }
        RunLoop.main.add(sampleTimer!, forMode: .common)
        sampleFocus()
        return ["stagedPasteStatus": "ready"]
    }
    private func sampleFocus() {
        guard let active, active.started == nil, !sampling else { return }
        sampling = true
        let id = active.id, epoch = focusEpoch, began = ProcessInfo.processInfo.systemUptime
        focusQueue.async { [weak self] in
            let target = StagedPasteContext.captureEmpty()
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.sampling = false
                guard self.active?.id == id, self.active?.started == nil, self.focusEpoch == epoch else { return }
                self.cached = target.map { ($0, began, epoch) }
            }
        }
    }
    func cancel() { stop(state: "cancelled", reason: "new-copy-or-cancel", restore: true) }
    private func stop(state: String, reason: String, restore: Bool) {
        let old = active
        active = nil; timer?.invalidate(); timer = nil
        sampleTimer?.invalidate(); sampleTimer = nil; cached = nil; focusEpoch += 1
        if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        tap = nil; source = nil
        lastState = state; lastReason = reason
        if restore, let old, old.started != nil, old.board.changeCount == old.count {
            let items = old.original.map { saved -> NSPasteboardItem in
                let item = NSPasteboardItem(); for (type, data) in saved.data { item.setData(data, forType: type) }; return item
            }
            old.board.clearContents(); _ = old.board.writeObjects(items)
        }
    }
    private func handle(_ type: CGEventType, _ event: CGEvent) -> Unmanaged<CGEvent>? {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            stop(state: "stopped", reason: "event-tap-disabled", restore: true); return Unmanaged.passUnretained(event)
        }
        guard let session = active, event.getIntegerValueField(.eventSourceUserData) != Self.eventTag else { return Unmanaged.passUnretained(event) }
        let key = event.getIntegerValueField(.keyboardEventKeycode)
        if session.started == nil && [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel].contains(type) {
            focusEpoch += 1; cached = nil
        }
        if session.started != nil {
            if type == .keyUp && key == 9 { session.vUp = true }
            else if type == .flagsChanged && !event.flags.contains(.maskCommand) { session.commandUp = true }
            else if type == .keyDown && key == 9 && !session.vUp { return nil }
            else if type == .keyDown || [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel].contains(type) {
                stop(state: "stopped", reason: "user-input-changed", restore: true)
            }
            return Unmanaged.passUnretained(event)
        }
        guard type == .keyDown,
              StagedPasteRules.chord(key: key, command: event.flags.contains(.maskCommand), shift: event.flags.contains(.maskShift),
                                    option: event.flags.contains(.maskAlternate), control: event.flags.contains(.maskControl)) else { return Unmanaged.passUnretained(event) }
        guard session.board.changeCount == session.count, ProcessInfo.processInfo.systemUptime < session.expires else {
            stop(state: "stopped", reason: "copy-expired-or-replaced", restore: false); return Unmanaged.passUnretained(event)
        }
        // The expensive structural walk runs outside the event tap. At the
        // actual user key we recheck the same editor's identity and empty value.
        guard let (context, sampledAt, epoch) = cached, epoch == focusEpoch,
              ProcessInfo.processInfo.systemUptime - sampledAt < 0.4, context.stillEmpty() else {
            stop(state: "standard-paste", reason: "empty-safe-editor-unverified", restore: false); return Unmanaged.passUnretained(event)
        }
        guard session.board.changeCount == session.count, context.sameFocus() else {
            stop(state: "stopped", reason: "focus-or-copy-changed", restore: false); return Unmanaged.passUnretained(event)
        }
        session.board.clearContents()
        guard session.board.setString(session.text, forType: .string) else {
            session.count = session.board.changeCount; session.started = ProcessInfo.processInfo.systemUptime
            stop(state: "stopped", reason: "text-clipboard-failed", restore: true); return Unmanaged.passUnretained(event)
        }
        session.count = session.board.changeCount; session.context = context; session.started = ProcessInfo.processInfo.systemUptime
        lastState = "waiting-for-text"; lastReason = "user-paste-started"
        // Pass the user's original Cmd+V through unchanged. The first stage
        // is normal paste; no AXSetValue, activation or synthetic text input.
        return Unmanaged.passUnretained(event)
    }
    private func tick() {
        guard let session = active else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard session.board.changeCount == session.count else { stop(state: "stopped", reason: "clipboard-replaced", restore: false); return }
        guard let started = session.started else {
            if now >= session.expires { stop(state: "expired", reason: "paste-not-triggered", restore: false) }; return
        }
        guard let context = session.context, context.sameFocus(), let value = context.textValue() else {
            stop(state: "stopped", reason: "focus-or-editor-unreadable", restore: true); return
        }
        if let posted = session.filesPosted {
            if StagedPasteRules.twoAttachments(value, expected: session.text) {
                stop(state: "completed", reason: "text-and-two-attachments-observed", restore: true)
            } else if now - posted >= 4 {
                stop(state: "unconfirmed", reason: "attachment-result-unverified", restore: true)
            }
            return
        }
        guard now - started < 3 else { stop(state: "stopped", reason: "text-confirmation-timeout", restore: true); return }
        if !StagedPasteRules.firstText(value, expected: session.text) {
            if !value.isEmpty { stop(state: "stopped", reason: "unexpected-editor-content", restore: true) }; return
        }
        if session.confirmed == nil { session.confirmed = now; firstConfirmedMS = (now - started) * 1000 }
        let keysReleased = !CGEventSource.keyState(.combinedSessionState, key: 9) &&
            !CGEventSource.keyState(.combinedSessionState, key: 54) && !CGEventSource.keyState(.combinedSessionState, key: 55)
        guard StagedPasteRules.mayPostFiles(confirmed: session.confirmed != nil, vUp: session.vUp,
                                            commandUp: session.commandUp && keysReleased, sameFocus: context.sameFocus(),
                                            ownsClipboard: session.board.changeCount == session.count, interrupted: false),
              context.selectionAtEnd(session.text) else { return }
        session.board.clearContents()
        guard session.board.writeObjects(handoffFileItems(session.files)),
              (session.board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) == session.files else {
            session.count = session.board.changeCount; stop(state: "stopped", reason: "file-clipboard-failed", restore: true); return
        }
        session.count = session.board.changeCount
        guard context.sameFocus(), context.textValue() == session.text, context.selectionAtEnd(session.text),
              session.board.changeCount == session.count,
              let source = CGEventSource(stateID: .privateState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: false) else {
            stop(state: "stopped", reason: "final-focus-or-events-unverified", restore: true); return
        }
        down.flags = .maskCommand; up.flags = .maskCommand
        down.setIntegerValueField(.eventSourceUserData, value: Self.eventTag)
        up.setIntegerValueField(.eventSourceUserData, value: Self.eventTag)
        down.postToPid(context.pid); up.postToPid(context.pid)
        session.filesPosted = ProcessInfo.processInfo.systemUptime
        fileGapMS = (session.filesPosted! - session.confirmed!) * 1000
        lastState = "checking-attachments"; lastReason = "files-paste-triggered"
    }

    static func selfTest() throws -> [String: Any] {
        func require(_ condition: Bool, _ message: String) throws { if !condition { throw HelperError(message) } }
        try require(StagedPasteRules.chord(key: 9, command: true, shift: false, option: false, control: false), "paste chord rejected")
        try require(!StagedPasteRules.chord(key: 36, command: true, shift: false, option: false, control: false), "Return accepted")
        try require(!StagedPasteRules.chord(key: 9, command: true, shift: true, option: false, control: false), "alternate chord accepted")
        let zero = CFRange(location: 0, length: 0)
        func safe(_ value: String?, _ children: Int?, _ secure: Bool = false, _ modal: Bool = false) -> Bool {
            StagedPasteRules.safeEditor(role: kAXTextAreaRole, subrole: secure ? kAXSecureTextFieldSubrole : "", enabled: true, writable: true,
                                       value: value, childCount: children, range: zero, count: nil, modal: modal)
        }
        try require(safe("", 0), "empty editor rejected")
        try require(!safe(nil, 0) && !safe(" ", 0) && !safe("draft", 0) && !safe("", nil) && !safe("", 1), "unknown or existing draft accepted")
        try require(!safe("", 0, true) && !safe("", 0, false, true), "secure or modal editor accepted")
        try require(!StagedPasteRules.safeEditor(role: kAXTextAreaRole, subrole: "", enabled: true, writable: false,
                                                 value: "", childCount: 0, range: zero, count: 0, modal: false), "read-only editor accepted")
        try require(!StagedPasteRules.safeEditor(role: kAXTextAreaRole, subrole: "", enabled: true, writable: true,
                                                 value: "", childCount: 0, range: nil, count: 0, modal: false), "unknown selection accepted")
        let text = "虚构订单 SAMPLE-ONLY\n"
        try require(StagedPasteRules.firstText(text, expected: text) && !StagedPasteRules.firstText("", expected: text), "text confirmation invalid")
        try require(StagedPasteRules.twoAttachments(text + "\u{fffc}\u{fffc}", expected: text) &&
                    StagedPasteRules.twoAttachments(text + "[未知][未知]", expected: text), "two-file observation rejected")
        try require(!StagedPasteRules.twoAttachments(text + "\u{fffc}", expected: text) && !StagedPasteRules.twoAttachments("changed\u{fffc}\u{fffc}", expected: text), "partial observation accepted")
        try require(StagedPasteRules.mayPostFiles(confirmed: true, vUp: true, commandUp: true, sameFocus: true, ownsClipboard: true, interrupted: false), "ready stage rejected")
        for bad in 0..<6 {
            let flags = (0..<6).map { $0 != bad }
            try require(!StagedPasteRules.mayPostFiles(confirmed: flags[0], vUp: flags[1], commandUp: flags[2], sameFocus: flags[3], ownsClipboard: flags[4], interrupted: !flags[5]), "unsafe stage accepted")
        }
        return ["ok": true, "pureStateTests": true, "systemClipboardUnchanged": true, "eventTapCreated": false, "targetApplicationAccessed": false, "sent": false]
    }
}
