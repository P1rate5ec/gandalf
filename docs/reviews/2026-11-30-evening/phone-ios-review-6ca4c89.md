# Review: lane/phone-ios at 6ca4c89 (plan Tasks 1 and 2)

Reviewer: independent (wrote none of it). Worktree read only; nothing edited, committed or run in the worktree
except the dry-run planner and the targeted vitest. Upstream read only.

## Verdict: clean for Tasks 1-2 as "written, not built" (no blocker). Fix the two majors before Task 8/9 start; the minors can ride along.

No blocker found. Invariant 6 holds (no card entry path, no secrets in codemagic.yaml, device secret only in
the Keychain and never logged). The Swift parses and type-checks (Catalyst approximation, below), the WAV
header and the end-of-speech detector are correct when run. The two majors are seam/contract mismatches that
will bite in Tasks 8-10, not defects in what is built today.

## Findings

### Major

M1. Signed bytes vs the contract's approval event. `native/ios/Nick/VoiceTransport.swift:31-63` and
`Approvals.swift:113-123,230` sign `payload + "\napprove"`, where `payload` is the raw event JSON string.
Task 3's contract (`lane/phone-srv:docs/phone/contract.md`, Events table) says the `approval` event data is
"the signed request {v, approval_id, ...} **plus what runs**". If the server sends one object with extra
"what runs" keys (or any key order/spacing other than `canonicalJson`), the phone signs bytes the server
never builds, and every tier-2 approval comes back `bad_signature`. `ApprovalRequest.init?(payload:)` accepts
extra keys silently, so phone tests will not catch it. Fix in the contract before Task 8/9: carry the exact
canonical request as its own string field (e.g. `{request: "<canonicalJson>", runs: {...}}`), or have the
phone rebuild `canonicalJson` from the eight fields; then the Task 9 shared vector must include a "what runs"
part to pin it.

M2. Event stream head-of-line blocking. `VoiceSession.swift:206-209` awaits `handle(event)` inside the
`for try await` loop, and `handle(.reply)` awaits `queueSpeech` -> `transport.fetchSpeech` (`:250-253,374-385`).
A slow or hung `GET /phone/speech/:turn_id` (URLSession default 60 s) holds every later event: a `stopped`
from the Mac, an `approval` (120 s lifetime) or `status`. Concretely: reply R1 arrives, its WAV fetch stalls,
the Mac presses Stop; the phone keeps showing "thinking", then when the fetch returns it queues and starts
playing R1 before the `stopped` event is even read (the epoch check runs before `.stopped` is handled). The
FakeTransport returns speech instantly, so `testStoppedSetsTheOrbToStoppedAndDropsQueuedAudio` cannot see
this. Fix: fetch speech in a child Task (ordered by an arrival index), keep `handle` non-blocking; add a test
with a fake whose `fetchSpeech` suspends until released.

### Minor

m1. Resume has no challenge. Seam `resume(keyID:signature:)` (VoiceTransport.swift:15) and the contract's
`POST /phone/resume {key_id, signature}` sign `{v:1, action:"resume", nonce, expires_at, device_id}`
(plan Task 10), but nothing gives the phone a nonce/expires_at (`stopped` event is `{}`, no challenge route),
and the body does not carry them, so the server cannot rebuild the bytes. Settle in Task 3/10 (e.g. `stopped`
carries `{nonce, expires_at}`, or a `GET /phone/resume` challenge).

m2. Seam drops contract data. `sendUtterance` returns only `turn_id` while `/phone/hear` answers
`{turn_id, text}` (the heard text is lost); `PhoneEvent.status` drops `turn_id`; no `fetchFile` for
`GET /phone/files/:id`, so `.file` events are only logged (`VoiceSession.swift:257-260`). Plan interface
is followed verbatim; extend it in Task 8.

m3. ATS off. `Nick/Info.plist` `NSAppTransportSecurity/NSAllowsArbitraryLoads = true`. No plain-http path
exists today (`parsePairURL` requires https, Pairing.swift:28), so the live risk is low, but spec D3 says
Tailscale serve with a publicly trusted `*.ts.net` cert and no pinning. The kept LAN mode (raw IP + self-signed
pin, `PinnedTrust`, `NetMode.lan`) is the only reason for ATS off and contradicts D3. Before any device build
(Task 8, at the latest Task 12): remove the ATS exception and refuse `m=lan` in `parsePairURL`.

m4. Apache-2.0 §4(b). LICENSE is upstream's byte for byte, NOTICE is good (upstream has no NOTICE, so §4(d)
asks nothing; no upstream file carried a copyright header, so §4(c) loses nothing). §4(b) asks that modified
files "carry prominent notices stating that You changed the files"; a central PROVENANCE.md is the common
lenient reading, not the strict one. TestFlight is distribution in object form. Cheap fix before
`ios-testflight`: one header line per changed file, e.g. `// Modified from the upstream project in NOTICE
(Apache-2.0); see PROVENANCE.md`. It must not say "Handby" or `ios_fork.test.ts:53-61` fails.

m5. Test weaknesses (`tests/unit/native/ios_fork.test.ts`).
- `:111-113` `^\s*import\s+LiveKit\b` misses `@preconcurrency import LiveKit` (the form this codebase uses
  for AVFoundation, DeviceAudio.swift:1) and `@_exported import`. Use `/^\s*(@\w+\s+)*import\s+LiveKit\b/m`.
  No Package.resolved/Package.swift exists (none upstream either), so not checking it is fine today; a
  `filesUnder(IOS)` check for `Package.resolved`/`Package.swift` costs one line.
- `:53-61` the /handby|bossvoice/i scan does read every file incl. png/ttf/wav/plists and file names; sound.
- `:205` the gitleaks test is `runIf` the binary: silently skipped where gitleaks is absent; the plan's
  "`pnpm secrets` finds nothing" is then covered only by the regexes.
- `:155` "no .xcodeproj" will fail on any machine that ran xcodegen locally: add `native/ios/*.xcodeproj/`
  to `.gitignore`.

m6. codemagic.yaml.
- Syntax is valid Codemagic: `triggering.events: [push]`, `branch_patterns` with `pattern/include/source`;
  `ios-testflight` has no `triggering` (manual only); integration and group are names only; no ids/secrets.
- `lane/phone*` also matches `lane/phone-srv` (server-only): every server push burns macOS minutes.
  Add `when: changeset: includes: ['native/ios/**', 'codemagic.yaml']` to `ios-test`.
- Simulator: with `xcode: latest` several runtimes can each have an "iPhone 16"; `simctl boot "iPhone 16"`
  and xcodebuild `name=iPhone 16` may pick different devices (the pre-boot then does nothing). Capture the
  UDID (`simctl create` prints it) and use `-destination id=$UDID`. Device type id
  `com.apple.CoreSimulator.SimDeviceType.iPhone-16` is correct; the test pins the literal destination string,
  so it would need the same change.
- `ios-test` artifacts `/tmp/xcodebuild_logs/*.log` are written only by Codemagic's `xcode-project` tool,
  not raw `xcodebuild`: the run keeps no logs. Add `-resultBundlePath build/Nick.xcresult` and collect it.

m7. Small Swift points. `phoneInt` (VoiceTransport.swift:96-99) accepts 1.7 as 1 (ran: tier 2.9 -> 2);
harmless because the server checks the signed bytes, but "integer" is the claim. `Upload.swift` is kept but
unused after file sending was removed. `DeviceAudio.swift:40` tap closure is built inside a `@MainActor`
class: fine in Swift 5 mode, but it will trap on the audio thread if `SWIFT_VERSION` goes to 6 (mark the
closure `@Sendable` or build it in a nonisolated static).

Checked and fine: VoiceSession on Stop (`.stopped` -> `agentStopped`, `dropSpeech` bumps the epoch, clears the
queue, stops playback; queued audio never plays); half-duplex mic close/reopen; 401 forgets the pairing and goes
idle without a retry storm; WAV header (ran: RIFF 36+n, PCM, 1 ch, 16000 Hz, 32000 B/s, align 2, 16 bit,
data n); detector (ran: 0.3 s voice + 0.8 s quiet -> ended; 0.1 s -> tooShort; 30 s cap at chunk 300).
Secret: `Pairing` JSON in one Keychain item, `AfterFirstUnlockThisDeviceOnly`; only used in the Bearer header
(Pairing.swift:117) and `transport.connect`; never in AppLog/print/os_log/UserDefaults (UserDefaults holds
only four UI toggles). Invariant 6: no CardEntry, no card/PAN/CVV/expiry/Luhn, no numeric keyboards; the
only `TextField` is the free-text bar. No `/card` route.

`pnpm check:fast` -> full: not a bug. The script deliberately fails closed for anything that is not a `.ts`
under src/tests/scripts (check_fast.ts:139-140), and `ios_fork.test.ts` reads every file under `native/ios`
and `codemagic.yaml` as text, which `vitest related` cannot see; marking them "non-TS, skip" would let a Swift
or yaml change pass the fast gate without that test. An optional improvement is a text-reader map
(`native/`, `codemagic.yaml` -> `tests/unit/native/`) that plans fast + that test instead of full.

## What I ran (exit codes)

- `swiftc -parse` all Nick, NickTests, NickWidgets sources (scratch, Swift 6.3.3): exit 0.
- `swiftc -typecheck` VoiceTransport.swift + Utterance.swift (macOS): exit 0.
- Per-file `swiftc -frontend -typecheck -swift-version 5 -target arm64-apple-ios18.0-macabi` over Nick/*.swift
  plus NickTests/*.swift (XCTest stubbed, `@testable import` removed; canary error file confirmed errors are
  reported): only "unavailable in Mac Catalyst" errors (ActivityKit, DataScannerViewController) and the canary;
  no other errors. NickWidgets not type-checked (WidgetKit Live Activity is not in Catalyst). This is an
  approximation, not an iOS build: invariant 9, still "not built".
- Harness binary in `/private/tmp/claude-501/phone-ios-review/` running `WAV.encode`, `UtteranceDetector`,
  `phoneInt`, `ApprovalRequest`: exit 0, results above.
- `npx tsx scripts/check_fast.ts --dry-run --base a510967`: exit 0, mode full (every native/ path and
  codemagic.yaml "outside what the import graph covers").
- `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 tests/unit/native/ios_fork.test.ts`:
  1 file, 9 passed (9), including the gitleaks case (gitleaks is at /opt/homebrew/bin, so it ran here).
  The exit code was not captured: zsh's `PIPESTATUS` came back empty. The vitest summary shows no failure.
