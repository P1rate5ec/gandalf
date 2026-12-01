# Security review 2: lane/phone-ios Tasks 8-9 and the review fixes (24651610, be5cbaff, 4d89c99a)

Reviewer: independent (wrote none of it). Worktree read only; nothing edited or committed there. Harnesses in
`/private/tmp/claude-501/ios-review2/`. Swift was not built for iOS: macOS 26.4 `swiftc` 6.3.3 only (invariant 9:
"written, not built").

## Verdict: clean for the security properties asked about. No blocker or major. Fix the two minors (m1, m2) before the first device build; the rest are notes.

## What holds (checked)

- **Signed bytes.** `ApprovalRequest.signedBytes = Data((request + "\napprove").utf8)` (VoiceTransport.swift:96).
  `request` is the event's string, unchanged (PhoneEvents.swift:91), and never re-serialised. Rebuilt vector harness
  against HEAD: the bytes equal `signed_bytes_hex` and the fixture's DER signature verifies (exit 0). Through SSE with
  CRLF line endings and a ` ` in the summary, the signed bytes are still exact (exit 0, see sse harness).
- **One source for the sheet, no swap before Face ID.** Summary, tier and expiry come from the same `ApprovalRequest`
  that gets signed. `show` drops a second event with the same `approval_id` (Approvals.swift:166), so a later event can
  never replace the card on screen. The sheet is `.sheet(item: cards.first)` (NickApp.swift:26). The button closure
  captures that sheet's `card`, and `approve(card)` signs `card.request.signedBytes` (Approvals.swift:184). With two
  approvals open, the second waits until the first closes. `busy` stops a double tap.
  Note (by design, contract R7): `action` and `runs` come from `what_runs`, which is not signed. They are bound only by
  the server's `payload_sha256` check (`tampered`). The phone cannot recompute that hash because the payload is
  escaped, so a dishonest server could show one action and sign for another. The phone already trusts that server,
  so this is not a phone defect.
- **Decline never signs.** `deny` sends `signature: nil` (Approvals.swift:199), and the transport also leaves
  key and signature out on a decline (HTTPSTransport.swift:160).
- **Enclave key.** `SecAccessControlCreateWithFlags(WhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet])`
  (Approvals.swift:49-51). Only the wrapped handle is stored. Each sign uses a new `LAContext` with no reuse window,
  so every signature asks for Face ID. There is no passcode fallback.
- **Bearer secret.** It is one Keychain item with `AfterFirstUnlockThisDeviceOnly`, not synchronizable
  (Pairing.swift:88). It is never written to a log, and UserDefaults holds only UI toggles.
- **Transport.** `pair` sends no Bearer (HTTPSTransport.swift:74). Ids are checked before they go into a path
  (`isPlainID`). ATS is on and there is no exception (Info.plist:20). I tested a cross-host redirect
  (127.0.0.1 -> localhost): URLSession **dropped** `Authorization` (server B logged `None`). A 401 on connect or on the
  stream forgets the pairing.
- **Pairing links.** 55 crafted links, including userinfo, `%40`, `%5C`, `%23`, `%2F`, `%00`, `%2500`, IP
  literals, `[::1]`, scheme games (`https:host`, `https:///`, http, wss, ftp), a trailing dot, a suffix trick,
  `m=lan` and `m=TAILSCALE`, `v=2`, and duplicate `u`. Every one either was refused or ended on a host that really
  is `*.ts.net`. Two encoding tricks normalise to a real `.ts.net` name instead of being refused: the ideographic
  full stop (`evil%E3%80%82com.ts.net` becomes `evil.com.ts.net`) and fullwidth letters. The check runs on the same
  normalised host that `URLRequest` uses, so the parsers never disagree. An IDN lookalike (Cyrillic `с`) becomes
  `xn--p-7tb.tail1.ts.net`, and the confirmation prompt shows it in that punycode form. Any tailnet's name is
  accepted; that is inherent to scanning a code, and the tap-to-pair confirmation guards against it.
- **M2.** The stream loop now calls `handle` without waiting (VoiceSession.swift:253). Each download is its own
  task in a FIFO that one drain task empties, so arrival order is kept. `dropSpeech` moves the epoch on, cancels
  the downloads and the drain, and clears the queue. A drain that wakes late sees the old epoch and returns
  without queueing anything. Everything runs on MainActor, and `drainTask = nil` happens with no await before it,
  so no wake-up can be lost. A reply that arrives after Stop is gated by `agentStopped`. Tests cover a hung
  download, arrival order and a cut-in.
- **Codemagic.** No secrets: the integration and the environment group are referenced by name only. `ios-test` is
  unsigned (`CODE_SIGNING_ALLOWED=NO`), uses no group and no integration, and runs only when the change touches
  native/ios or codemagic.yaml. `ios-testflight` has no `triggering`, so it is manual only, and
  ios_fork.test.ts:272 pins that.

## Findings

**m1 (minor, availability, fails closed). Opening the app while the phone is locked can lose or replace the approval key.**
`EnclaveSigner.load` (Approvals.swift:43-53) treats any read failure as "no key". The handle item is
`WhenPasscodeSetThisDeviceOnly`, so while the phone is locked `SecItemCopyMatching` returns
`errSecInteractionNotAllowed`. The Lock Screen intents (`authenticationPolicy = .alwaysAllowed`,
ControlIntents.swift:13,30 and ToggleMuteIntent.swift:9) touch `VoiceSession.shared`, which touches
`ApprovalCenter.shared`, which calls `EnclaveSigner.load()` while the phone is locked.
Concrete case: Bobby taps the Control Center mic control on a locked phone. The app has no key in memory, so it
either keeps `signer` nil for the life of the process (only refusals work) or makes a new key, overwrites the handle,
and gets 409 `key_conflict`, which tells him to pair again. Fix: create a key only on `errSecItemNotFound`, treat
`errSecInteractionNotAllowed` as "load it later" (make `signer` lazy or reloadable), and check the return of
`SecItemAdd`. The code was inherited from upstream, but Task 9's signing depends on it.
Related: with `.biometryCurrentSet`, re-enrolling Face ID makes the key unusable for good, and nothing makes a new
one, so every approval fails with "Face ID didn't confirm it".

**m2 (minor). Approval cards survive a pairing change or a 401.** Nothing clears `ApprovalCenter.cards` when
`pair`, `forget` or `lostPairing` runs. Concrete case: Mac A sends an approval, then Bobby pairs Mac B. The old
card is still on screen, Face ID signs A's request, and the signature goes to B (which answers `not_found`). It
cannot be replayed, because A also needs the Bearer secret and the request binds A's `device_id`, but it is a
signature the owner did not mean for B. Fix: clear the cards (and the refusals) on every pairing change. Optionally,
`show` could also refuse a request whose `deviceID` is not the paired device's id.

**n1 (note). The SSE parser bounds only single lines** (PhoneEvents.swift:16,34). One message with 64 data lines of
about 1 MiB each was delivered whole as 67,108,287 bytes. After an overlong line, the message's later lines are
still collected. The doc comment says "dropped with the rest of its message", but in fact they are dispatched
under the event name `message` and then dropped by the decoder. A following `event:` line would bring them back.
Only the trusted server can send this. Cap the total size of a message, and skip input until the next blank line
after an overlong line.

**n2 (note).** A 401 from `decide`, `say`, `hear` or `key` is not treated as "forget the pairing". Only the stream
does that, and the stream reconnects within about 30 s. A port above 65535 is accepted by `parsePairURL` (the
connection then fails). A BOM at the start of the stream would lose the first event. `brew install xcodegen` is not
pinned to a version. A branch push that edits codemagic.yaml could add `triggering` to `ios-testflight`, because
Codemagic builds with the yaml on the pushed branch; that is a branch-protection matter.

## What I ran (exits)

- `ios-review2/pair`: 55 crafted links through `parsePairURL` and `URLRequest`. Exit 1 only because I had guessed
  wrong on 10 links that normalise to a real `.ts.net` host. None got past the check (analysis above).
- `ios-review2/redir`: real URLSession, Authorization on a 302 to another host: dropped. Exit 0.
- `ios-review2/sse`: CRLF, CR, a CRLF split across reads, comments, unknown events, missing fields, non-JSON, BOM,
  overlong lines, a 64 MiB message, and tier given as bool, fraction or string. Exit 1 because of the intended
  n1 failures and one invalid test of my own (I split JSON in the middle of a string).
- `ios-review2/vector` rebuilt from HEAD sources against `tests/fixtures/phone/approval_vector.json`: ALL OK, exit 0.
- `ios-review2/tr`: HTTPSTransportTests and SSEParserTests rebuilt from HEAD with the implementer's XCTest shim:
  56 asserts, 0 failures, exit 0.
- `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 tests/unit/native/ios_fork.test.ts`:
  1 file, 10 tests passed, exit 0.
