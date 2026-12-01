import Foundation

/// One server-sent event: its `event:` name and its `data:` lines joined by "\n".
struct SSEMessage: Equatable, Sendable {
    let event: String
    let data: String
}

/// The bytes of a `text/event-stream` into messages, by the rules of the format that the phone server uses
/// (`docs/phone/contract.md`, Events): a line ends in LF, CRLF or CR; a blank line dispatches what came before it;
/// a line starting with `:` is a comment (the server's keep-alive); one space after the field's colon is dropped;
/// `id` and `retry` are ignored; a message without data is not dispatched. Pure: fed bytes as they arrive, so a
/// line (or a UTF-8 character) split across reads still parses.
struct SSEParser {
    /// A longer line is dropped (with the rest of its message), so a broken server can't grow memory without end.
    static let maxLine = 1 << 20

    private var line: [UInt8] = []
    private var overlong = false
    private var afterCR = false
    private var event = ""
    private var data: [String] = []
    private var hasData = false

    mutating func push(_ byte: UInt8) -> SSEMessage? {
        if afterCR {
            afterCR = false
            if byte == 0x0A { return nil }  // the LF of a CRLF
        }
        switch byte {
        case 0x0A: return endLine()
        case 0x0D: afterCR = true; return endLine()
        default:
            if line.count < Self.maxLine { line.append(byte) } else { overlong = true }
            return nil
        }
    }

    mutating func push<S: Sequence>(_ bytes: S) -> [SSEMessage] where S.Element == UInt8 {
        var out: [SSEMessage] = []
        for b in bytes { if let m = push(b) { out.append(m) } }
        return out
    }

    private mutating func endLine() -> SSEMessage? {
        defer { line.removeAll(keepingCapacity: true) }
        if overlong {  // drop this line and the message it belongs to
            overlong = false
            hasData = false
            data = []
            event = ""
            return nil
        }
        if line.isEmpty {
            defer { event = ""; data = []; hasData = false }
            guard hasData else { return nil }
            return SSEMessage(event: event.isEmpty ? "message" : event, data: data.joined(separator: "\n"))
        }
        let text = String(decoding: line, as: UTF8.self)
        if text.hasPrefix(":") { return nil }
        var field = Substring(text)
        var value = Substring("")
        if let colon = text.firstIndex(of: ":") {
            field = text[..<colon]
            value = text[text.index(after: colon)...]
            if value.first == " " { value = value.dropFirst() }
        }
        switch field {
        case "event": event = String(value)
        case "data": data.append(String(value)); hasData = true
        default: break  // id, retry, anything else
        }
        return nil
    }
}

extension PhoneEvent {
    /// An event from the server's stream, or nil for one this build doesn't know or whose data isn't what the
    /// contract says (skipped, never fatal).
    init?(sse m: SSEMessage) {
        guard let o = (try? JSONSerialization.jsonObject(with: Data(m.data.utf8))) as? [String: Any] else { return nil }
        switch m.event {
        case "status":
            guard let turn = o["turn_id"] as? String, let state = o["state"] as? String else { return nil }
            self = .status(turnID: turn, state: state, label: o["label"] as? String)
        case "reply":
            guard let turn = o["turn_id"] as? String, let text = o["text"] as? String else { return nil }
            self = .reply(turnID: turn, text: text)
        case "approval":
            // `request` stays the exact string the server sent: that string is what gets signed.
            guard let request = o["request"] as? String, let runs = o["what_runs"] as? String,
                  let r = ApprovalRequest(request: request, whatRuns: runs) else { return nil }
            self = .approval(r)
        case "file":
            guard let id = o["id"] as? String, let name = o["name"] as? String else { return nil }
            self = .file(id: id, name: name)
        case "stopped": self = .stopped
        case "resumed": self = .resumed
        default: return nil
        }
    }
}
