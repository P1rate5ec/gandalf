// The owner agent's eyes and hands on macOS (src/adapters/computer/mac_driver.ts).
// One JSON request on stdin, one JSON answer on stdout, then exit. No network, writes no file,
// asks for no permission (AXIsProcessTrusted never prompts), reads no secure field's value.
// Every act names the window that was approved ("expect") and is refused when another is in front.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation

typealias Object = [String: Any]

func answer(_ object: Object) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    exit(0)
}
func refuse(_ code: String, _ more: Object = [:]) -> Never {
    answer(more.merging(["ok": false, "code": code]) { _, new in new })
}

// MARK: the accessibility tree

let messageTimeout: Float = 1.0
func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func text(_ element: AXUIElement, _ name: String) -> String {
    (attribute(element, name) as? String) ?? ""
}
func child(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
func children(_ element: AXUIElement) -> [AXUIElement] {
    (attribute(element, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}
func pidOf(_ element: AXUIElement) -> pid_t {
    var pid: pid_t = 0
    return AXUIElementGetPid(element, &pid) == .success ? pid : -1
}
func frameOf(_ element: AXUIElement) -> CGRect? {
    guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute),
        CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var box = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &box)
    else { return nil }
    return CGRect(origin: point, size: box)
}
func isSecure(_ element: AXUIElement) -> Bool {
    text(element, kAXSubroleAttribute) == (kAXSecureTextFieldSubrole as String)
        || text(element, kAXRoleAttribute) == "AXSecureTextField"
}
func oneLine(_ value: String, _ limit: Int) -> String {
    let flat = value.split(whereSeparator: { $0.isNewline || $0 == "\"" }).joined(separator: " ")
    return flat.count > limit ? String(flat.prefix(limit)) + "..." : flat
}
/// Role and label: how an element is shown to the owner and checked again when acting.
func describe(_ element: AXUIElement) -> String {
    let role = text(element, kAXRoleAttribute)
    var label = text(element, kAXTitleAttribute)
    if label.isEmpty { label = text(element, kAXDescriptionAttribute) }
    if label.isEmpty { label = text(element, kAXPlaceholderValueAttribute) }
    if label.isEmpty, role == (kAXStaticTextRole as String) { label = text(element, kAXValueAttribute) }
    return "\(role) \"\(oneLine(label, 80))\""
}

// MARK: what is in front

let authWindows: Set<String> = [
    "SecurityAgent", "coreautha", "coreauthd", "LocalAuthenticationRemoteService", "universalAccessAuthWarn",
    "UserNotificationCenter", "loginwindow", "AuthenticationServicesAgent",
]
func authPromptOnScreen() -> Bool {
    guard
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [Object]
    else { return true }
    return windows.contains { window in
        guard let owner = window[kCGWindowOwnerName as String] as? String, authWindows.contains(owner) else {
            return false
        }
        return ((window[kCGWindowAlpha as String] as? Double) ?? 1) > 0
    }
}
func pageAddress(_ window: AXUIElement) -> String {
    var queue = [window]
    var seen = 0
    let end = Date().addingTimeInterval(1.5)
    while !queue.isEmpty, seen < 600, Date() < end {
        let element = queue.removeFirst()
        seen += 1
        if text(element, kAXRoleAttribute) == "AXWebArea" {
            if let url = attribute(element, "AXURL") as? URL { return url.absoluteString }
            if let url = attribute(element, "AXURL") as? String { return url }
        }
        queue.append(contentsOf: children(element))
    }
    return text(window, kAXDocumentAttribute)
}
struct Front {
    let app: NSRunningApplication
    let window: AXUIElement?
    let focus: AXUIElement?
    let json: Object
}
func front() -> Front {
    guard let app = NSWorkspace.shared.frontmostApplication else { refuse("no_front_window") }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, messageTimeout)
    let window = child(element, kAXFocusedWindowAttribute) ?? child(element, kAXMainWindowAttribute)
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, messageTimeout)
    let focus = child(system, kAXFocusedUIElementAttribute)
    let box = window.flatMap(frameOf) ?? .zero
    return Front(
        app: app, window: window, focus: focus,
        json: [
            "pid": Int(app.processIdentifier), "bundle": app.bundleIdentifier ?? "", "app": app.localizedName ?? "",
            "title": window.map { text($0, kAXTitleAttribute) } ?? "", "url": window.map(pageAddress) ?? "",
            "frame": [Int(box.minX), Int(box.minY), Int(box.width), Int(box.height)],
            "secure": IsSecureEventInputEnabled() || (focus.map(isSecure) ?? false),
            "auth_prompt": authPromptOnScreen(),
        ])
}
func sameScreen(_ now: Object, _ expected: Object) -> Bool {
    for name in ["bundle", "title", "url"] where (now[name] as? String) != (expected[name] as? String) { return false }
    return (now["pid"] as? Int) == (expected["pid"] as? Int) && (now["frame"] as? [Int]) == (expected["frame"] as? [Int])
}
/// The window the owner approved is in front and nothing secret has the focus, right now.
func requireApprovedScreen(_ request: Object) -> Front {
    guard let expected = request["expect"] as? Object else { refuse("screen_changed") }
    let now = front()
    if now.json["auth_prompt"] as? Bool != false { refuse("auth_prompt") }
    if now.json["secure"] as? Bool != false { refuse("secure_field") }
    if !sameScreen(now.json, expected) { refuse("screen_changed") }
    return now
}
func requireFocus(_ now: Front) {
    guard let focus = now.focus else { refuse("no_focus") }
    if pidOf(focus) != now.app.processIdentifier { refuse("focus_elsewhere") }
}

// MARK: looking

func read() -> Never {
    let now = front()
    var lines: [String] = []
    let end = Date().addingTimeInterval(5)
    let limits = now.window.flatMap(frameOf)
    var number = 0
    func walk(_ element: AXUIElement, _ depth: Int) {
        if depth > 40 || lines.count >= 400 || Date() > end { return }
        let role = text(element, kAXRoleAttribute)
        let secure = isSecure(element)
        let shown = describe(element)
        let value = secure ? "" : oneLine((attribute(element, kAXValueAttribute) as? String) ?? "", 200)
        if let box = frameOf(element), box.width > 1, box.height > 1 {
            if let limits, !limits.intersects(box) { return }
            let named = !shown.hasSuffix("\"\"") || !value.isEmpty || secure
            let control = ["AXButton", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
                "AXComboBox", "AXLink", "AXMenuItem", "AXSlider", "AXImage"].contains(role)
            if named || control {
                number += 1
                var line = "\(number). \(shown)"
                if secure { line += " [password field, never read or used]" }
                else if !value.isEmpty, !shown.contains(value) { line += " value \"\(value)\"" }
                lines.append(line + " at \(Int(box.midX)),\(Int(box.midY))")
            }
        }
        if secure { return }
        for next in children(element) { walk(next, depth + 1) }
    }
    if let window = now.window { walk(window, 0) }
    if lines.count >= 400 || Date() > end { lines.append("(cut: there is more on the screen)") }
    answer(["ok": true, "front": now.json, "lines": lines])
}

// MARK: acting

func number(_ request: Object, _ name: String) -> Double {
    guard let value = request[name] as? NSNumber, value.doubleValue.isFinite else { refuse("bad_action") }
    return value.doubleValue
}
/// The point lies on the approved element, in the approved window of the front app.
func requireElement(_ request: Object, _ now: Front) -> CGPoint {
    let point = CGPoint(x: number(request, "x"), y: number(request, "y"))
    guard let expected = request["element"] as? String, !expected.isEmpty else { refuse("bad_action") }
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, messageTimeout)
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found) == .success,
        let hit = found, pidOf(hit) == now.app.processIdentifier
    else { refuse("element_changed") }
    var matched = false
    var inMenu = false
    var inWindow = false
    var current: AXUIElement? = hit
    for step in 0..<40 {
        guard let element = current else { break }
        if isSecure(element) { refuse("secure_field") }
        if step < 6, describe(element) == expected { matched = true }
        let role = text(element, kAXRoleAttribute)
        if role == (kAXMenuRole as String) || role == (kAXMenuBarRole as String) { inMenu = true }
        if let window = now.window, CFEqual(element, window) { inWindow = true }
        current = child(element, kAXParentAttribute)
    }
    if let window = now.window, let own = child(hit, kAXWindowAttribute), CFEqual(own, window) { inWindow = true }
    if !matched || !(inWindow || inMenu) { refuse("element_changed") }
    return point
}
func mouse(_ type: CGEventType, _ point: CGPoint) {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
    else { refuse("helper_failed") }
    event.post(tap: .cghidEventTap)
    usleep(30_000)
}
let keyCodes: [String: Int] = [
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
    "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
    "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
    "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
    "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3,
    "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
    "enter": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape, "space": kVK_Space, "backspace": kVK_Delete,
    "delete": kVK_ForwardDelete, "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow,
    "right": kVK_RightArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
    "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7,
    "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12, "-": kVK_ANSI_Minus,
    "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash,
    ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash,
    "`": kVK_ANSI_Grave,
]
let flags: [String: CGEventFlags] = [
    "cmd": .maskCommand, "shift": .maskShift, "alt": .maskAlternate, "ctrl": .maskControl,
]
func press(_ code: Int, _ modifiers: CGEventFlags, _ unicode: [UniChar]? = nil) {
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down) else {
            refuse("helper_failed")
        }
        event.flags = modifiers
        if let unicode { event.keyboardSetUnicodeString(stringLength: unicode.count, unicodeString: unicode) }
        event.post(tap: .cghidEventTap)
        usleep(8_000)
    }
}
func typeText(_ request: Object) {
    guard let words = request["text"] as? String, !words.isEmpty, words.count <= 4000 else { refuse("bad_action") }
    var piece: [UniChar] = []
    // The screen is checked again before every few characters: a window that appears takes none.
    func flush() {
        if piece.isEmpty { return }
        requireFocus(requireApprovedWindow(request))
        press(0, [], piece)
        piece = []
    }
    for character in words {
        if character == "\n" || character == "\t" {
            flush()
            requireFocus(requireApprovedWindow(request))
            press(character == "\n" ? kVK_Return : kVK_Tab, [])
            continue
        }
        piece.append(contentsOf: Array(String(character).utf16))
        if piece.count >= 12 { flush() }
    }
    flush()
}
/// While typing, a title may gain an "edited" mark: the app, window place and page must not change.
func requireApprovedWindow(_ request: Object) -> Front {
    guard let expected = request["expect"] as? Object else { refuse("screen_changed") }
    let now = front()
    if now.json["auth_prompt"] as? Bool != false { refuse("auth_prompt") }
    if now.json["secure"] as? Bool != false { refuse("secure_field") }
    var relaxed = now.json
    relaxed["title"] = expected["title"]
    if !sameScreen(relaxed, expected) { refuse("screen_changed") }
    if let title = now.json["title"] as? String, title.contains("Nick AI OS") { refuse("own_page") }
    return now
}
func wait(_ start: (@escaping (Bool) -> Void) -> Void) {
    let gate = DispatchSemaphore(value: 0)
    var worked = false
    start { ok in
        worked = ok
        gate.signal()
    }
    if gate.wait(timeout: .now() + 8) == .timedOut || !worked { refuse("not_opened") }
}
func openApp(_ request: Object) {
    guard let name = request["app"] as? String, !name.contains("/"), !name.contains("..") else { refuse("bad_action") }
    let never = Set(((request["never"] as? [String]) ?? []).map { $0.lowercased() })
    let folders = [
        "/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities",
        NSHomeDirectory() + "/Applications",
    ]
    for folder in folders {
        let url = URL(fileURLWithPath: "\(folder)/\(name).app")
        guard let bundle = Bundle(url: url.resolvingSymlinksInPath()) else { continue }
        guard let id = bundle.bundleIdentifier, !never.isEmpty, !never.contains(id.lowercased()) else {
            refuse("protected_app")
        }
        wait { done in
            NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                done(error == nil)
            }
        }
        return
    }
    refuse("not_found")
}
func openURL(_ url: URL) {
    wait { done in
        NSWorkspace.shared.open(url, configuration: NSWorkspace.OpenConfiguration()) { _, error in done(error == nil) }
    }
}

/// The app macOS asks the owner to allow: the nearest parent that is a real app.
func responsibleApp() -> String {
    var pid = getppid()
    for _ in 0..<12 where pid > 1 {
        if let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier != nil,
            app.activationPolicy == .regular
        {
            return app.localizedName ?? ""
        }
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var query: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        if sysctl(&query, 4, &info, &size, nil, 0) != 0 || size == 0 { return "" }
        pid = info.kp_eproc.e_ppid
    }
    return ""
}

// MARK: one request

let input = FileHandle.standardInput.readDataToEndOfFile()
guard input.count <= 100_000,
    let request = (try? JSONSerialization.jsonObject(with: input)) as? Object, let verb = request["verb"] as? String
else { refuse("bad_action") }

let trusted = AXIsProcessTrusted()
if verb == "status" { answer(["ok": true, "trusted": trusted, "responsible": responsibleApp()]) }
if !trusted { refuse("not_trusted", ["responsible": responsibleApp()]) }

switch verb {
case "front": answer(["ok": true, "front": front().json])
case "read": read()
case "click":
    let point = requireElement(request, requireApprovedScreen(request))
    mouse(.mouseMoved, point)
    // The move itself may have opened something: look again.
    _ = requireElement(request, requireApprovedScreen(request))
    mouse(.leftMouseDown, point)
    mouse(.leftMouseUp, point)
case "move":
    mouse(.mouseMoved, requireElement(request, requireApprovedScreen(request)))
case "scroll":
    let point = requireElement(request, requireApprovedScreen(request))
    let amount = Int32(max(-50, min(50, number(request, "amount"))))
    mouse(.mouseMoved, point)
    guard
        let event = CGEvent(
            scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: amount, wheel2: 0, wheel3: 0)
    else { refuse("helper_failed") }
    event.post(tap: .cghidEventTap)
    usleep(50_000)
case "type":
    requireFocus(requireApprovedScreen(request))
    typeText(request)
case "key":
    requireFocus(requireApprovedScreen(request))
    guard let name = request["key"] as? String, let code = keyCodes[name],
        let names = request["modifiers"] as? [String], names.allSatisfy({ flags[$0] != nil })
    else { refuse("bad_action") }
    press(code, names.reduce(into: CGEventFlags()) { $0.insert(flags[$1] ?? []) })
case "open_app":
    _ = requireApprovedScreen(request)
    openApp(request)
case "open_file":
    _ = requireApprovedScreen(request)
    guard let path = request["path"] as? String, path.hasPrefix("/") else { refuse("bad_action") }
    openURL(URL(fileURLWithPath: path))
case "open_url":
    _ = requireApprovedScreen(request)
    guard let raw = request["url"] as? String, let url = URL(string: raw), ["http", "https"].contains(url.scheme ?? "")
    else { refuse("bad_action") }
    openURL(url)
default: refuse("bad_action")
}
answer(["ok": true])
