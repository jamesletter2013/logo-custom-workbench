import AppKit
import ApplicationServices
import Foundation

enum StagedPasteError: Error { case permissionRequired, unavailable, invalidPacket }
enum StagedEnabledRead: Equatable {
    case enabled, disabled, unsupported, noValue, failed
    var diagnosticName: String {
        switch self {
        case .enabled: return "AXEN_TRUE"
        case .disabled: return "AXEN_FALSE"
        case .unsupported: return "AXEN_UNSUPPORTED"
        case .noValue: return "AXEN_NO_VALUE"
        case .failed: return "AXEN_ERROR"
        }
    }
}
enum StagedChildrenRead: Equatable {
    case count(Int), unsupported, noValue, failed
    var diagnosticName: String {
        switch self { case .count: return "readable"; case .unsupported: return "unsupported"; case .noValue: return "no-value"; case .failed: return "failed" }
    }
}
struct StagedWecomHeaderFact {
    let role: String
    let value: String?
    let labels: [String]
}
struct StagedWecomHeaderSelection {
    let index: Int
    let title: String
    let kind: String
}

// Pure predicates are also exercised without opening General, an event tap,
// an accessibility application, or another application's UI.
struct StagedPasteRules {
    static func primaryConversationScrollIndices(_ roles: [String], branchIndex: Int) -> [Int]? {
        guard branchIndex > 0, branchIndex <= roles.count,
              let separator = (0..<branchIndex).last(where: { roles[$0] == kAXSplitterRole }) else { return nil }
        return (0..<separator).filter { roles[$0] == kAXScrollAreaRole }
    }
    static func legacyWecomHeader(_ nodes: [StagedWecomHeaderFact], branchIndex: Int) -> StagedWecomHeaderSelection? {
        guard branchIndex > 0, branchIndex < nodes.count else { return nil }
        for index in (0..<branchIndex).reversed() {
            let node = nodes[index]
            if node.role == kAXStaticTextRole && node.labels.contains("文件传输助手") {
                return StagedWecomHeaderSelection(index: index, title: "文件传输助手", kind: "self")
            }
            if node.role == kAXTextFieldRole, let title = node.value, !title.isEmpty, title.count <= 200, index > 0,
               nodes[index - 1].role == kAXButtonRole, nodes[index - 1].labels.contains("添加群成员") {
                return StagedWecomHeaderSelection(index: index, title: title, kind: "group")
            }
        }
        return nil
    }
    static func selectedChatMatches(_ labels: [String], title: String) -> Bool {
        guard !title.isEmpty else { return false }
        return labels.contains { label in
            if label == title { return true }
            guard label.hasPrefix(title), label.count > title.count else { return false }
            return label.dropFirst(title.count).first?.isWhitespace == true
        }
    }
    static func wecomHeader(_ nodes: [StagedWecomHeaderFact], branchIndex: Int, selectedLabels: [String]) -> StagedWecomHeaderSelection? {
        guard branchIndex > 0, branchIndex < nodes.count else { return nil }
        var matches: [StagedWecomHeaderSelection] = []
        for index in 0..<branchIndex {
            let node = nodes[index]
            let hasMembersBefore = index > 0 && nodes[index - 1].role == kAXButtonRole && nodes[index - 1].labels.contains("添加群成员")
            var title: String?, kind = ""
            if node.role == kAXStaticTextRole && node.labels.contains("文件传输助手") {
                title = "文件传输助手"; kind = "self"
            } else if hasMembersBefore && node.role == kAXTextFieldRole {
                title = node.value; kind = "group"
            } else if hasMembersBefore && node.role == kAXStaticTextRole {
                title = ([node.value].compactMap { $0 } + node.labels).first(where: { !$0.isEmpty }); kind = "direct"
            }
            guard let title, !title.isEmpty, title.count <= 200, !title.contains("\n"), !title.contains("\r"),
                  selectedChatMatches(selectedLabels, title: title) else { continue }
            matches.append(StagedWecomHeaderSelection(index: index, title: title, kind: kind))
        }
        return matches.count == 1 ? matches[0] : nil
    }
    static func wecomEnabledCompatibility(role: String, verifiedComposer: Bool, writable: Bool, value: String?, count: Int?, range: CFRange?) -> Bool {
        role == kAXTextAreaRole && verifiedComposer && writable && value == "" && count == 0 && range?.location == 0 && range?.length == 0
    }
    static func acceptsEnabled(_ read: StagedEnabledRead, verifiedWecomCompatibility: Bool, writable: Bool) -> Bool {
        guard writable else { return false }
        switch read {
        case .enabled: return true
        case .disabled, .unsupported, .noValue: return verifiedWecomCompatibility
        case .failed: return false
        }
    }
    static func freshSample(completedAt: Double, now: Double) -> Bool { now >= completedAt && now - completedAt < 0.4 }
    static func emptyChildren(_ read: StagedChildrenRead, verifiedWecomComposer: Bool, value: String?, count: Int?, range: CFRange?) -> Bool {
        switch read {
        case .count(let children): return children == 0
        case .unsupported, .noValue:
            // This exception relies on the observed WeCom composer exposing
            // every attachment in its value/character count. Never infer an
            // empty draft from a failed AX call, absent value, or absent count.
            return verifiedWecomComposer && value == "" && count == 0 && range?.location == 0 && range?.length == 0
        case .failed: return false
        }
    }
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
private func stagedAXChildrenRead(_ element: AXUIElement) -> StagedChildrenRead {
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value)
    switch error {
    case .success: return (value as? [AXUIElement]).map { .count($0.count) } ?? .failed
    case .attributeUnsupported: return .unsupported
    case .noValue: return .noValue
    default: return .failed
    }
}
private func stagedAXEnabledRead(_ element: AXUIElement) -> StagedEnabledRead {
    var raw: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, kAXEnabledAttribute as CFString, &raw)
    switch error {
    case .attributeUnsupported: return .unsupported
    case .noValue: return .noValue
    case .success:
        guard let raw, [CFBooleanGetTypeID(), CFNumberGetTypeID()].contains(CFGetTypeID(raw)), let number = raw as? NSNumber,
              number.doubleValue == 0 || number.doubleValue == 1 else { return .failed }
        return number.boolValue ? .enabled : .disabled
    default: return .failed
    }
}
private func stagedAXCharacterCount(_ element: AXUIElement) -> Int? {
    guard let raw = stagedAXValue(element, kAXNumberOfCharactersAttribute), CFGetTypeID(raw) == CFNumberGetTypeID(),
          let number = raw as? NSNumber, number.intValue >= 0, number.doubleValue == Double(number.intValue) else { return nil }
    return number.intValue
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

private struct StagedSelectedRowsRead {
    let rows: [AXUIElement]
    let direct: Bool
}
private func stagedSelectedRows(_ table: AXUIElement) -> StagedSelectedRowsRead? {
    var raw: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(table, kAXSelectedRowsAttribute as CFString, &raw)
    if result == .success {
        guard let rows = raw as? [AXUIElement], rows.count <= 512,
              rows.allSatisfy({ stagedAXString($0, kAXRoleAttribute) == kAXRowRole }) else { return nil }
        return StagedSelectedRowsRead(rows: rows, direct: true)
    }
    guard result == .attributeUnsupported || result == .noValue,
          let rows = stagedAXChildren(table), rows.count <= 512 else { return nil }
    // Qt may omit AXSelectedRows. Read only the table's direct row flags,
    // never the descendants of the chat history or the contents of all rows.
    return StagedSelectedRowsRead(rows: rows.filter { stagedAXString($0, kAXRoleAttribute) == kAXRowRole &&
        (stagedAXValue($0, kAXSelectedAttribute) as? NSNumber)?.boolValue == true }, direct: false)
}
private func stagedSelectedRowLabels(_ row: AXUIElement) -> [String] {
    var primaryText: [String]?, cellLabels: [String] = [], visited = 0
    func collect(_ node: AXUIElement, _ depth: Int) {
        visited += 1; guard primaryText == nil, depth <= 4, visited <= 64 else { return }
        let role = stagedAXString(node, kAXRoleAttribute)
        if role == kAXCellRole { cellLabels.append(contentsOf: stagedLabels(node)) }
        if [kAXStaticTextRole, kAXTextFieldRole].contains(role ?? "") {
            let labels = stagedLabels(node).filter { !$0.isEmpty }
            if !labels.isEmpty { primaryText = labels; return }
        }
        for child in stagedAXChildren(node) ?? [] { collect(child, depth + 1) }
    }
    collect(row, 0)
    // The observed row exposes title+preview in its first accessible text,
    // with time separately. Do not match a later preview/time/avatar label.
    return primaryText ?? (stagedLabels(row) + cellLabels)
}
private struct StagedConversationSelection {
    let table: AXUIElement
    let row: AXUIElement
    let sidebar: AXUIElement
    let parent: AXUIElement
    let rowParent: AXUIElement
    let tableParent: AXUIElement
    let direct: Bool
    func matches(_ title: String) -> Bool {
        guard stagedAXEqual(stagedAXElement(sidebar, kAXParentAttribute), parent),
              stagedAXEqual(stagedAXElement(table, kAXParentAttribute), tableParent),
              stagedAXEqual(stagedAXElement(row, kAXParentAttribute), rowParent) else { return false }
        if direct {
            guard let selected = stagedSelectedRows(table), selected.direct, selected.rows.count == 1,
                  stagedAXEqual(selected.rows[0], row) else { return false }
        } else {
            // The initial bounded snapshot established one selected primary
            // conversation row. Recheck its identity/selection, not every row.
            guard (stagedAXValue(row, kAXSelectedAttribute) as? NSNumber)?.boolValue == true else { return false }
        }
        return StagedPasteRules.selectedChatMatches(stagedSelectedRowLabels(row), title: title)
    }
}
private func stagedConversationSelection(headerContainer: AXUIElement, branchIndex: Int, window: AXUIElement,
                                          diagnostics: inout [String: Any]) -> StagedConversationSelection? {
    func proofs(_ table: AXUIElement, sidebar: AXUIElement, parent: AXUIElement) -> [StagedConversationSelection]? {
        guard let read = stagedSelectedRows(table), let tableParent = stagedAXElement(table, kAXParentAttribute) else { return nil }
        var result: [StagedConversationSelection] = []
        for row in read.rows {
            guard let rowParent = stagedAXElement(row, kAXParentAttribute) else { return nil }
            for retained in [table, row, sidebar, parent, rowParent, tableParent] { AXUIElementSetMessagingTimeout(retained, 0.06) }
            result.append(StagedConversationSelection(table: table, row: row, sidebar: sidebar, parent: parent,
                                                       rowParent: rowParent, tableParent: tableParent, direct: read.direct))
        }
        return result
    }
    // In the observed raw layout the primary list is inside the same split
    // group: scroll/table, then pane separator/image/header, then composer.
    if let children = stagedAXChildren(headerContainer),
       let scrollIndices = StagedPasteRules.primaryConversationScrollIndices(children.map { stagedAXString($0, kAXRoleAttribute) ?? "" }, branchIndex: branchIndex) {
        var found: [StagedConversationSelection] = [], tables = 0
        for scrollIndex in scrollIndices {
            let scroll = children[scrollIndex]
            for table in stagedAXChildren(scroll) ?? [] where stagedAXString(table, kAXRoleAttribute) == kAXTableRole {
                tables += 1
                guard let selected = proofs(table, sidebar: scroll, parent: headerContainer) else { return nil }
                found.append(contentsOf: selected)
            }
        }
        diagnostics["selectionSource"] = "header-container-primary-table"
        diagnostics["selectedConversationCount"] = found.count; diagnostics["primaryTableCount"] = tables
        if tables > 0 { return tables == 1 && found.count == 1 ? found[0] : nil }
    }
    var branch = headerContainer, visited = 0
    for _ in 0..<4 {
        guard let parent = stagedAXElement(branch, kAXParentAttribute), let siblings = stagedAXChildren(parent),
              let index = siblings.firstIndex(where: { stagedAXEqual($0, branch) }) else { break }
        var found: [StagedConversationSelection] = [], failed = false
        func inspect(_ node: AXUIElement, sidebar: AXUIElement, depth: Int) {
            visited += 1; guard visited <= 256, depth <= 6 else { failed = true; return }
            if stagedAXString(node, kAXRoleAttribute) == kAXTableRole {
                guard let selected = proofs(node, sidebar: sidebar, parent: parent) else { failed = true; return }
                found.append(contentsOf: selected)
                return
            }
            for child in stagedAXChildren(node) ?? [] { inspect(child, sidebar: sidebar, depth: depth + 1) }
        }
        // The observed primary conversation list is left of the chat detail.
        // Excluding the detail branch prevents scanning its history AXTable.
        for sibling in siblings[..<index] where stagedAXString(sibling, kAXRoleAttribute) == kAXScrollAreaRole {
            inspect(sibling, sidebar: sibling, depth: 0)
        }
        diagnostics["selectionSource"] = "preceding-scroll-sibling"
        diagnostics["selectedConversationCount"] = found.count; diagnostics["selectionSearchNodes"] = visited
        if failed { diagnostics["selectionSearchWithinBounds"] = false; return nil }
        if !found.isEmpty { return found.count == 1 ? found[0] : nil }
        if stagedAXEqual(parent, window) { break }; branch = parent
    }
    return nil
}

private struct StagedPasteContext {
    let pid: pid_t
    let app: AXUIElement
    let window: AXUIElement
    let editor: AXUIElement
    let editorRole: String
    let wecomEnabledCompatibility: Bool
    let windowTitle: String?
    // WeCom reuses an editor between chats. Its observed stable header is
    // guarded in addition to the native window/editor identity.
    let chatHeader: AXUIElement?
    let chatTitle: String?
    let chatBranch: AXUIElement?
    let chatContainer: AXUIElement?
    let chatSelection: StagedConversationSelection?

    static func captureEmpty() -> StagedPasteContext? {
        var diagnostics: [String: Any] = [:]
        return captureEmpty(diagnostics: &diagnostics)
    }
    static func captureEmpty(diagnostics: inout [String: Any]) -> StagedPasteContext? {
        diagnostics = ["stage": "capture-started", "accepted": false]
        func reject(_ stage: String) -> StagedPasteContext? { diagnostics["stage"] = stage; return nil }
        guard let front = NSWorkspace.shared.frontmostApplication else { return reject("no-front-application") }
        guard front.processIdentifier != getpid() else { return reject("target-is-helper") }
        diagnostics["wecom"] = front.bundleIdentifier == "com.tencent.WeWorkMac"
        let app = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.06)
        guard let window = stagedAXElement(app, kAXFocusedWindowAttribute) else { return reject("focused-window-unreadable") }
        guard stagedAXString(window, kAXSubroleAttribute) == kAXStandardWindowSubrole else { return reject("window-not-standard") }
        guard (stagedAXValue(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty else { return reject("window-has-sheet") }
        guard let editor = stagedAXElement(app, kAXFocusedUIElementAttribute) else { return reject("focused-editor-unreadable") }
        AXUIElementSetMessagingTimeout(editor, 0.06)
        let editorRole = stagedAXString(editor, kAXRoleAttribute) ?? ""
        diagnostics["editorRole"] = [kAXTextAreaRole, kAXTextFieldRole].contains(editorRole) ? editorRole : "other"
        guard [kAXTextAreaRole, kAXTextFieldRole].contains(editorRole) else { return reject("focused-element-not-editor") }
        guard stagedAXString(editor, kAXSubroleAttribute) != kAXSecureTextFieldSubrole,
              (stagedAXValue(editor, "AXProtectedContent") as? NSNumber)?.boolValue != true else { return reject("secure-editor") }
        var parent: AXUIElement? = editor, reachedWindow = false, modal = false
        for _ in 0..<24 {
            guard let node = parent else { break }
            let role = stagedAXString(node, kAXRoleAttribute), subrole = stagedAXString(node, kAXSubroleAttribute)
            if (stagedAXValue(node, "AXModal") as? NSNumber)?.boolValue == true || role == kAXSheetRole || subrole == kAXDialogSubrole { modal = true }
            if stagedAXEqual(node, window) { reachedWindow = true; break }
            parent = stagedAXElement(node, kAXParentAttribute)
        }
        guard reachedWindow else { return reject("editor-window-ancestry-unverified") }
        guard !modal else { return reject("modal-ancestor") }
        let enabled = stagedAXEnabledRead(editor)
        let writable = stagedAXWritable(editor), value = stagedAXString(editor, kAXValueAttribute), range = stagedAXRange(editor)
        let count = stagedAXCharacterCount(editor)
        let childrenRead = stagedAXChildrenRead(editor)
        diagnostics["enabled"] = enabled == .enabled; diagnostics["enabledState"] = enabled.diagnosticName; diagnostics["writable"] = writable
        diagnostics["valueReadable"] = value != nil; diagnostics["valueEmpty"] = value == ""
        diagnostics["characterCountReadable"] = count != nil; diagnostics["characterCountZero"] = count == 0
        diagnostics["selectionReadable"] = range != nil; diagnostics["selectionZero"] = range?.location == 0 && range?.length == 0
        diagnostics["childrenState"] = childrenRead.diagnosticName
        if case .count(let children) = childrenRead { diagnostics["childCount"] = children }
        guard writable else { return reject("editor-not-writable") }
        guard value != nil else { return reject("editor-value-unreadable") }
        guard value == "" else { return reject("draft-not-empty") }
        guard let range, range.location == 0, range.length == 0 else { return reject("selection-not-empty-origin") }
        guard count == nil || count == 0 else { return reject("character-count-not-zero") }
        var header: AXUIElement?, title: String?, branch: AXUIElement?, container: AXUIElement?, selection: StagedConversationSelection?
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
                  let immediateIndex = immediate.firstIndex(where: { stagedAXEqual($0, group) }) else { return reject("wecom-composer-layout-unverified") }
            var currentBranch = group
            if immediateIndex == 0 {
                let roles = immediate.map { stagedAXString($0, kAXRoleAttribute) ?? "" }
                guard roles == [kAXSplitGroupRole] || roles == [kAXSplitGroupRole, kAXSplitterRole, kAXScrollAreaRole],
                      let next = stagedAXElement(outer, kAXParentAttribute) else { return reject("wecom-wrapper-unverified") }
                currentBranch = outer; outer = next
            }
            guard let children = stagedAXChildren(outer), let groupIndex = children.firstIndex(where: { stagedAXEqual($0, currentBranch) }), groupIndex > 0 else { return reject("wecom-header-container-unverified") }
            let facts = children.map { node -> StagedWecomHeaderFact in
                let role = stagedAXString(node, kAXRoleAttribute) ?? ""
                let semantic = [kAXStaticTextRole, kAXTextFieldRole, kAXButtonRole].contains(role)
                return StagedWecomHeaderFact(role: role, value: semantic ? stagedAXString(node, kAXValueAttribute) : nil,
                                             labels: semantic ? stagedLabels(node) : [])
            }
            if let legacy = StagedPasteRules.legacyWecomHeader(facts, branchIndex: groupIndex) {
                // Preserve the self/group routes already observed to work.
                // The new direct-chat selection proof must not gate these.
                header = children[legacy.index]; title = legacy.title
                diagnostics["headerKind"] = legacy.kind; diagnostics["selectedChatProofRequired"] = false
            } else {
                guard let selected = stagedConversationSelection(headerContainer: outer, branchIndex: groupIndex, window: window, diagnostics: &diagnostics) else {
                    return reject("wecom-selected-conversation-unverified")
                }
                guard let match = StagedPasteRules.wecomHeader(facts, branchIndex: groupIndex, selectedLabels: stagedSelectedRowLabels(selected.row)), match.kind == "direct" else {
                    return reject("wecom-header-selection-mismatch")
                }
                header = children[match.index]; title = match.title; selection = selected
                diagnostics["headerKind"] = match.kind; diagnostics["selectedHeaderMatched"] = true
                diagnostics["selectedChatProofRequired"] = true
            }
            branch = currentBranch; container = outer
            if selection != nil {
                for retained in [header, branch, container].compactMap({ $0 }) { AXUIElementSetMessagingTimeout(retained, 0.06) }
            }
        }
        diagnostics["verifiedWecomComposer"] = header != nil
        guard StagedPasteRules.emptyChildren(childrenRead, verifiedWecomComposer: header != nil, value: value, count: count, range: range) else {
            return reject("draft-children-unverified")
        }
        // WeCom's observed writable, focused composer may report AXEnabled
        // false or explicitly omit the attribute. Establish this exception
        // only after the exact composer/header and exact empty draft checks.
        let enabledCompatibility = StagedPasteRules.wecomEnabledCompatibility(role: editorRole, verifiedComposer: header != nil,
                                                                              writable: writable, value: value, count: count, range: range)
        diagnostics["wecomEnabledCompatibility"] = enabledCompatibility
        diagnostics["enabledCompatibilityUsed"] = enabledCompatibility && enabled != .enabled
        guard StagedPasteRules.acceptsEnabled(enabled, verifiedWecomCompatibility: enabledCompatibility, writable: writable) else {
            return reject(enabled == .disabled ? "editor-disabled" : "editor-enabled-unverified")
        }
        let result = StagedPasteContext(pid: front.processIdentifier, app: app, window: window, editor: editor,
                                        editorRole: editorRole, wecomEnabledCompatibility: enabledCompatibility,
                                        windowTitle: stagedAXString(window, kAXTitleAttribute), chatHeader: header, chatTitle: title,
                                        chatBranch: branch, chatContainer: container, chatSelection: selection)
        guard result.sameFocus() else { return reject("focus-changed-during-capture") }
        diagnostics["stage"] = "safe-empty-editor"; diagnostics["accepted"] = true
        return result
    }
    func sameFocus() -> Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
              stagedAXEqual(stagedAXElement(app, kAXFocusedWindowAttribute), window),
              stagedAXEqual(stagedAXElement(app, kAXFocusedUIElementAttribute), editor),
              stagedAXString(editor, kAXRoleAttribute) == editorRole,
              stagedAXString(editor, kAXSubroleAttribute) != kAXSecureTextFieldSubrole,
              (stagedAXValue(editor, "AXProtectedContent") as? NSNumber)?.boolValue != true,
              stagedAXString(window, kAXSubroleAttribute) == kAXStandardWindowSubrole,
              stagedAXWritable(editor),
              stagedAXString(window, kAXTitleAttribute) == windowTitle,
              (stagedAXValue(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty else { return false }
        if let chatHeader, let chatTitle, let chatBranch, let chatContainer {
            guard stagedAXEqual(stagedAXElement(chatBranch, kAXParentAttribute), chatContainer),
                  stagedAXChildren(chatContainer)?.contains(where: { stagedAXEqual($0, chatHeader) }) == true,
                  stagedLabels(chatHeader).contains(chatTitle) else { return false }
            if let chatSelection, !chatSelection.matches(chatTitle) { return false }
        }
        return StagedPasteRules.acceptsEnabled(stagedAXEnabledRead(editor),
                                               verifiedWecomCompatibility: wecomEnabledCompatibility && chatHeader != nil,
                                               writable: true)
    }
    func textValue() -> String? {
        guard sameFocus(), let value = stagedAXString(editor, kAXValueAttribute) else { return nil }
        if let count = stagedAXValue(editor, kAXNumberOfCharactersAttribute) as? NSNumber,
           count.intValue != value.utf16.count,
           count.intValue != value.replacingOccurrences(of: "[未知]", with: "\u{fffc}").utf16.count { return nil }
        return value
    }
    func stillEmpty() -> Bool {
        var diagnostics: [String: Any] = [:]
        return stillEmpty(diagnostics: &diagnostics)
    }
    func stillEmpty(diagnostics: inout [String: Any]) -> Bool {
        diagnostics = ["accepted": false]
        diagnostics["enabledState"] = stagedAXEnabledRead(editor).diagnosticName
        diagnostics["wecomEnabledCompatibility"] = wecomEnabledCompatibility
        guard sameFocus() else { diagnostics["stage"] = "focus-changed"; return false }
        let value = stagedAXString(editor, kAXValueAttribute), range = stagedAXRange(editor)
        let count = stagedAXCharacterCount(editor)
        let children = stagedAXChildrenRead(editor)
        diagnostics["childrenState"] = children.diagnosticName
        diagnostics["characterCountReadable"] = count != nil; diagnostics["characterCountZero"] = count == 0
        guard value == "" else { diagnostics["stage"] = value == nil ? "editor-value-unreadable" : "draft-not-empty"; return false }
        guard let range, range.location == 0, range.length == 0 else { diagnostics["stage"] = "selection-not-empty-origin"; return false }
        guard count == nil || count == 0 else { diagnostics["stage"] = "character-count-not-zero"; return false }
        guard StagedPasteRules.emptyChildren(children, verifiedWecomComposer: chatHeader != nil, value: value, count: count, range: range) else {
            diagnostics["stage"] = "draft-children-unverified"; return false
        }
        diagnostics["stage"] = "safe-empty-editor"; diagnostics["accepted"] = true
        return true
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
    private var lastFocusCheck: [String: Any] = ["stage": "not-sampled", "accepted": false]

    func status() -> [String: Any] {
        var result: [String: Any] = ["state": lastState, "reason": lastReason,
                                   "accessibilityTrusted": AXIsProcessTrusted(), "eventPostingTrusted": CGPreflightPostEventAccess(),
                                   "armed": active != nil, "sent": false]
        if let firstConfirmedMS { result["firstTextConfirmedMs"] = firstConfirmedMS }
        if let fileGapMS { result["confirmedToFilesMs"] = fileGapMS }
        var focusCheck = lastFocusCheck
        focusCheck["cacheAvailable"] = cached != nil
        if let (_, completedAt, _) = cached { focusCheck["cacheAgeMs"] = max(0, ProcessInfo.processInfo.systemUptime - completedAt) * 1000 }
        result["focusCheck"] = focusCheck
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
        result["editorEnabledState"] = stagedAXEnabledRead(editor).diagnosticName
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
        var focusCheck: [String: Any] = [:]
        result["safeEmptyEditor"] = StagedPasteContext.captureEmpty(diagnostics: &focusCheck) != nil
        result["focusCheck"] = focusCheck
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
        lastFocusCheck = ["stage": "not-sampled", "accepted": false]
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
            var diagnostics: [String: Any] = [:]
            let target = StagedPasteContext.captureEmpty(diagnostics: &diagnostics)
            let completed = ProcessInfo.processInfo.systemUptime
            diagnostics["durationMs"] = (completed - began) * 1000
            let completedDiagnostics = diagnostics
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.sampling = false
                guard self.active?.id == id, self.active?.started == nil, self.focusEpoch == epoch else { return }
                // Capture itself may take longer than the cache lifetime.
                // Its final sameFocus check establishes identity at completion;
                // the user's key still rechecks focus and the exact empty draft.
                self.cached = target.map { ($0, completed, epoch) }
                self.lastFocusCheck = completedDiagnostics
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
        guard let (context, sampledAt, epoch) = cached else {
            lastFocusCheck["pasteGate"] = "focus-cache-missing"
            stop(state: "standard-paste", reason: "empty-safe-editor-unverified", restore: false); return Unmanaged.passUnretained(event)
        }
        let now = ProcessInfo.processInfo.systemUptime
        lastFocusCheck["pasteCacheAgeMs"] = max(0, now - sampledAt) * 1000
        guard epoch == focusEpoch, StagedPasteRules.freshSample(completedAt: sampledAt, now: now) else {
            lastFocusCheck["pasteGate"] = epoch == focusEpoch ? "focus-cache-expired" : "focus-cache-invalidated"
            stop(state: "standard-paste", reason: "empty-safe-editor-unverified", restore: false); return Unmanaged.passUnretained(event)
        }
        var recheck: [String: Any] = [:]
        let empty = context.stillEmpty(diagnostics: &recheck)
        lastFocusCheck["pasteRecheck"] = recheck
        guard empty else {
            lastFocusCheck["pasteGate"] = "empty-editor-recheck-failed"
            stop(state: "standard-paste", reason: "empty-safe-editor-unverified", restore: false); return Unmanaged.passUnretained(event)
        }
        lastFocusCheck["pasteGate"] = "accepted"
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
        func headerFact(_ role: String, _ value: String? = nil, _ labels: [String] = []) -> StagedWecomHeaderFact {
            StagedWecomHeaderFact(role: role, value: value, labels: labels.isEmpty ? value.map { [$0] } ?? [] : labels)
        }
        // Fixtures mirror the observed self/group/direct header roles. Names
        // are synthetic and the selector must accept any matching chat title.
        let directFixture = [headerFact(kAXSplitterRole), headerFact(kAXImageRole), headerFact(kAXButtonRole, nil, ["添加群成员"]),
                             headerFact(kAXStaticTextRole, "示例联系人"), headerFact(kAXButtonRole, nil, ["问大圆"]), headerFact(kAXSplitGroupRole)]
        let directRawFixture = [headerFact(kAXButtonRole), headerFact(kAXTextFieldRole, ""), headerFact(kAXScrollAreaRole),
                                headerFact(kAXSplitterRole), headerFact(kAXImageRole), headerFact(kAXButtonRole, nil, ["添加群成员"]),
                                headerFact(kAXStaticTextRole, "另一个示例联系人"), headerFact(kAXButtonRole, nil, ["问大圆"]), headerFact(kAXSplitGroupRole)]
        let groupFixture = [headerFact(kAXImageRole), headerFact(kAXButtonRole, nil, ["添加群成员"]),
                            headerFact(kAXTextFieldRole, "示例工作群"), headerFact(kAXButtonRole), headerFact(kAXSplitGroupRole)]
        let selfFixture = [headerFact(kAXButtonRole), headerFact(kAXTextFieldRole, ""), headerFact(kAXScrollAreaRole),
                           headerFact(kAXSplitterRole), headerFact(kAXImageRole), headerFact(kAXStaticTextRole, "文件传输助手"), headerFact(kAXSplitGroupRole)]
        try require(StagedPasteRules.wecomHeader(directFixture, branchIndex: 5, selectedLabels: ["示例联系人 预览甲", "12:00"])?.kind == "direct", "direct header fixture rejected")
        try require(StagedPasteRules.wecomHeader(directRawFixture, branchIndex: 8, selectedLabels: ["另一个示例联系人 预览甲"])?.index == 6 &&
                    StagedPasteRules.primaryConversationScrollIndices(directRawFixture.map { $0.role }, branchIndex: 8) == [2], "in-container primary conversation fixture rejected")
        try require(StagedPasteRules.primaryConversationScrollIndices([kAXButtonRole, kAXScrollAreaRole, kAXSplitterRole, kAXScrollAreaRole, kAXSplitGroupRole], branchIndex: 4) == [1] &&
                    StagedPasteRules.primaryConversationScrollIndices([kAXScrollAreaRole, kAXSplitGroupRole], branchIndex: 1) == nil,
                    "unrelated navigation or detail scroll included in primary list")
        try require(StagedPasteRules.wecomHeader(groupFixture, branchIndex: 4, selectedLabels: ["示例工作群\n预览甲"])?.kind == "group", "group header fixture rejected")
        try require(StagedPasteRules.wecomHeader(selfFixture, branchIndex: 6, selectedLabels: ["文件传输助手 预览甲"])?.kind == "self", "self header fixture rejected")
        try require(StagedPasteRules.legacyWecomHeader(selfFixture, branchIndex: 6)?.kind == "self" &&
                    StagedPasteRules.legacyWecomHeader(groupFixture, branchIndex: 4)?.kind == "group" &&
                    StagedPasteRules.legacyWecomHeader(directFixture, branchIndex: 5) == nil, "verified legacy route changed or direct bypassed selection")
        try require(StagedPasteRules.wecomHeader(directFixture, branchIndex: 5, selectedLabels: ["示例联系人 变化后的预览", "13:00"])?.index == 3,
                    "dynamic preview changed chat identity")
        try require(StagedPasteRules.wecomHeader(directFixture, branchIndex: 5, selectedLabels: ["示例联系人甲 预览"]) == nil &&
                    StagedPasteRules.wecomHeader(directFixture, branchIndex: 5, selectedLabels: ["其他联系人 示例联系人"]) == nil &&
                    StagedPasteRules.wecomHeader(directFixture, branchIndex: 5, selectedLabels: []) == nil, "wrong or absent selected chat accepted")
        let noteFixture = [headerFact(kAXTextAreaRole, "示例联系人"), headerFact(kAXStaticTextRole, "示例联系人"), headerFact(kAXSplitGroupRole)]
        try require(StagedPasteRules.wecomHeader(noteFixture, branchIndex: 2, selectedLabels: ["示例联系人 预览"]) == nil, "unbounded static/note title accepted")
        let ambiguousFixture = [headerFact(kAXButtonRole, nil, ["添加群成员"]), headerFact(kAXStaticTextRole, "同名示例"),
                                headerFact(kAXButtonRole, nil, ["添加群成员"]), headerFact(kAXTextFieldRole, "同名示例"), headerFact(kAXSplitGroupRole)]
        try require(StagedPasteRules.wecomHeader(ambiguousFixture, branchIndex: 4, selectedLabels: ["同名示例 预览"]) == nil, "ambiguous headers accepted")
        let verifiedWecom = StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: true,
                                                                      writable: true, value: "", count: 0, range: zero)
        try require(verifiedWecom, "verified WeCom enabled compatibility rejected")
        for enabled in [StagedEnabledRead.disabled, .unsupported, .noValue] {
            try require(StagedPasteRules.acceptsEnabled(enabled, verifiedWecomCompatibility: verifiedWecom, writable: true), "known WeCom enabled representation rejected")
            try require(!StagedPasteRules.acceptsEnabled(enabled, verifiedWecomCompatibility: false, writable: true) &&
                        !StagedPasteRules.acceptsEnabled(enabled, verifiedWecomCompatibility: true, writable: false), "non-WeCom or read-only enabled exception accepted")
        }
        try require(!StagedPasteRules.acceptsEnabled(.failed, verifiedWecomCompatibility: true, writable: true) &&
                    StagedPasteRules.acceptsEnabled(.enabled, verifiedWecomCompatibility: false, writable: true), "enabled errors or ordinary true handled incorrectly")
        try require(!StagedPasteRules.wecomEnabledCompatibility(role: kAXTextFieldRole, verifiedComposer: true, writable: true, value: "", count: 0, range: zero) &&
                    !StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: false, writable: true, value: "", count: 0, range: zero) &&
                    !StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: true, writable: false, value: "", count: 0, range: zero) &&
                    !StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: true, writable: true, value: "draft", count: 0, range: zero) &&
                    !StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: true, writable: true, value: "", count: nil, range: zero) &&
                    !StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: true, writable: true, value: "", count: 1, range: zero) &&
                    !StagedPasteRules.wecomEnabledCompatibility(role: kAXTextAreaRole, verifiedComposer: true, writable: true, value: "", count: 0, range: nil), "unverified composer enabled exception accepted")
        // A slow structural capture still yields a fresh observation when it
        // completes; queue delay after completion must continue to expire it.
        try require(StagedPasteRules.freshSample(completedAt: 11, now: 11.1) &&
                    !StagedPasteRules.freshSample(completedAt: 10, now: 11.1) &&
                    !StagedPasteRules.freshSample(completedAt: 11, now: 11.5), "completion freshness invalid")
        for children in [StagedChildrenRead.unsupported, .noValue] {
            try require(StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: "", count: 0, range: zero), "verified WeCom leaf rejected")
            try require(!StagedPasteRules.emptyChildren(children, verifiedWecomComposer: false, value: "", count: 0, range: zero), "unknown ordinary leaf accepted")
            try require(!StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: "", count: nil, range: zero) &&
                        !StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: nil, count: 0, range: zero) &&
                        !StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: " ", count: 0, range: zero) &&
                        !StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: "", count: 1, range: zero) &&
                        !StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: "", count: 0, range: nil) &&
                        !StagedPasteRules.emptyChildren(children, verifiedWecomComposer: true, value: "", count: 0, range: CFRange(location: 1, length: 0)), "unverified WeCom draft accepted")
        }
        try require(!StagedPasteRules.emptyChildren(.failed, verifiedWecomComposer: true, value: "", count: 0, range: zero) &&
                    !StagedPasteRules.emptyChildren(.count(1), verifiedWecomComposer: true, value: "", count: 0, range: zero) &&
                    StagedPasteRules.emptyChildren(.count(0), verifiedWecomComposer: false, value: "", count: nil, range: zero), "children error handling invalid")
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
        return ["ok": true, "pureStateTests": true, "samplingCompletionFreshness": true, "wecomLeafToleranceBounded": true,
                "wecomEnabledCompatibilityBounded": true,
                "wecomHeaderFixtures": true,
                "systemClipboardUnchanged": true, "eventTapCreated": false, "targetApplicationAccessed": false, "sent": false]
    }
}
