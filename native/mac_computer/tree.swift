// Reading the accessibility tree: what an element is, says and contains. No acting here.
import AppKit
import ApplicationServices
import Foundation

typealias Object = [String: Any]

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

/// Everything an element says about itself, for the judge: never a value that was typed.
func facts(_ element: AXUIElement) -> Object {
    let role = text(element, kAXRoleAttribute)
    var texts = [
        text(element, kAXTitleAttribute), text(element, kAXDescriptionAttribute), text(element, kAXHelpAttribute),
        text(element, kAXPlaceholderValueAttribute), text(element, kAXIdentifierAttribute),
    ]
    if role == (kAXStaticTextRole as String) { texts.append(text(element, kAXValueAttribute)) }
    if let title = child(element, kAXTitleUIElementAttribute) { texts.append(text(title, kAXValueAttribute)) }
    if ["AXButton", "AXLink", "AXMenuItem", "AXCell", "AXRow", "AXCheckBox", "AXRadioButton"].contains(role) {
        var left = 30
        func inner(_ parent: AXUIElement, _ depth: Int) {
            if depth > 4 { return }
            for next in children(parent) where left > 0 && !isSecure(next) {
                left -= 1
                texts.append(text(next, kAXTitleAttribute))
                texts.append(text(next, kAXDescriptionAttribute))
                if text(next, kAXRoleAttribute) == (kAXStaticTextRole as String) {
                    texts.append(text(next, kAXValueAttribute))
                }
                inner(next, depth + 1)
            }
        }
        inner(element, 0)
    }
    var out: Object = ["role": isSecure(element) ? "AXSecureTextField" : role]
    out["texts"] = texts.filter { !$0.isEmpty }.map { String($0.prefix(300)) }
    if let url = attribute(element, "AXURL") as? URL { out["url"] = url.absoluteString }
    return out
}
func factsOutwards(_ start: AXUIElement?) -> [Object] {
    var out: [Object] = []
    var current = start
    while let element = current, out.count < 60 {
        if text(element, kAXRoleAttribute) == (kAXApplicationRole as String) { break }
        // Far out, only the role counts (is it inside a page?).
        out.append(out.count < 14 ? facts(element) : ["role": text(element, kAXRoleAttribute), "texts": [String]()])
        current = child(element, kAXParentAttribute)
    }
    return out
}
func sameFacts(_ a: Any?, _ b: Any?) -> Bool {
    guard let a = a as? [Object], let b = b as? [Object],
        let one = try? JSONSerialization.data(withJSONObject: a, options: [.sortedKeys]),
        let two = try? JSONSerialization.data(withJSONObject: b, options: [.sortedKeys])
    else { return false }
    return one == two
}
func elementAt(_ point: CGPoint) -> AXUIElement? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, messageTimeout)
    var found: AXUIElement?
    return AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found) == .success ? found : nil
}
