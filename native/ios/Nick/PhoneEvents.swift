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
    /// The most one message may hold (its lines and their line ends; comments don't count). A longer message is
    /// dropped whole: everything up to its blank line is skipped, so a broken server can't grow memory without
    /// end and no tail of it is ever dispatched (iOS review 2 n1).
    static let maxMessage = 256 << 10

    private var line: [UInt8] = []
    /// Bytes on the current line, kept or not (0 at its end means a blank line).
    private var lineLength = 0
    private var inComment = false
    /// Bytes of the message so far (its finished lines).
    private var messageBytes = 0
    /// Past `maxMessage`: skip to the next blank line.
    private var skipping = false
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
            if lineLength == 0, byte == 0x3A { inComment = true }  // ":" first: a comment, never kept
            lineLength += 1
            if inComment || skipping { return nil }
            if messageBytes + line.count + 1 > Self.maxMessage { skipRestOfMessage() } else { line.append(byte) }
            return nil
        }
    }

    mutating func push<S: Sequence>(_ bytes: S) -> [SSEMessage] where S.Element == UInt8 {
        var out: [SSEMessage] = []
        for b in bytes { if let m = push(b) { out.append(m) } }
        return out
    }

    private mutating func skipRestOfMessage() {
        skipping = true
        line.removeAll()
        data = []
        event = ""
        hasData = false
    }

    private mutating func endLine() -> SSEMessage? {
        defer {
            line.removeAll(keepingCapacity: true)
            lineLength = 0
            inComment = false
        }
        if lineLength == 0 {  // a blank line ends the message
            defer { event = ""; data = []; hasData = false; messageBytes = 0; skipping = false }
            guard !skipping, hasData else { return nil }
            return SSEMessage(event: event.isEmpty ? "message" : event, data: data.joined(separator: "\n"))
        }
        if inComment || skipping { return nil }
        messageBytes += line.count + 1
        let text = String(decoding: line, as: UTF8.self)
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
