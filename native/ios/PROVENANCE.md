# Provenance of `native/ios`

Source: Handby by Peeyush Meher, <https://github.com/Peeyushmeher/handby>, folder `ios/` at commit
`ddb3507` (`ddb35079105c7e91548e1e8424597d7d5a1e5c3f`, 2026-11-30), Apache-2.0 (`LICENSE` here is upstream's).
Copied from the read-only clone `~/Documents/handby-upstream` on 2026-11-30 (plan
`docs/superpowers/plans/2026-11-30-owner-phone-app.md`, Task 1; spec D1 and D7). Nothing upstream was edited.

Apache-2.0 section 4(b): every file below whose change is not "Unchanged" (and `/codemagic.yaml`) carries the line
"Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md." at its top
(`tests/unit/native/ios_fork.test.ts` checks it against this table).

## Names: `naming.env` and how `project.yml` reads it

The product name, slug and bundle id live only in `naming.env` (`APP_NAME=Nick`, `APP_SLUG=nick`,
`BUNDLE_ID=com.example.nick`). XcodeGen expands `${VAR}` from the process environment when it generates the
project, and it has no option to read a `.env` file itself (its `include:` takes YAML specs only). So the
simplest way that works: load the file into the environment, then generate.

```sh
cd native/ios && set -a && . ./naming.env && set +a && xcodegen generate
```

`codemagic.yaml` does exactly this (and, for TestFlight, also copies the three lines into `$CM_ENV` so later
steps see `$BUNDLE_ID`). Both workflows refuse to generate when a name is empty, because XcodeGen would
otherwise leave `${BUNDLE_ID}` in the project as literal text (checked locally with XcodeGen 2026-11-30:
with the file loaded the project carries `com.example.nick`, `.widgets` and `.tests`, display name `Nick`,
`APP_SLUG = nick`, and the scheme `Nick`; no `.xcodeproj` is committed).

What each name drives: `APP_NAME` is the display name (home screen, Siri's app name, the feedback subject);
`APP_SLUG` is the pairing link scheme (`nick://`) and Siri's one-word alias; `BUNDLE_ID` is the app id and
the `.widgets` / `.tests` ids. The Xcode target names `Nick`, `NickWidgets`, `NickTests` and the Swift module
`Nick` are fixed code identifiers (tests say `@testable import Nick`), so a later product rename edits
`naming.env` only.

## Files taken

Upstream path (under `ios/`) → path here. "Renamed" means only `BossVoice` → `Nick` in names and comments.

| Upstream | Here | Change |
|---|---|---|
| `project.yml` | `project.yml` | Rewritten around `naming.env` (above); targets `BossVoice*` → `Nick*`; Handby CLI comment removed; Face ID text says "your assistant". Task 2: the LiveKit package (`client-sdk-swift` 2.19.0) and its dependency removed. iOS review: the Local Network usage text removed (no LAN mode) |
| `BossVoice/BossVoiceApp.swift` | `Nick/NickApp.swift` | Renamed; removed teach-a-task, handoff note and Use phone/Use computer buttons, card entry, voice picker, the computers list (Settings shows the one paired computer with Pair again and Forget). Task 2: the orb and title follow `session.orb` / `statusText` (Stopped), a tap on the orb starts, cuts in or ends the utterance; photo/file sending removed (the HTTPS contract has no upload route); text bar sends through the transport |
| `BossVoice/VoiceSession.swift` | `Nick/VoiceSession.swift` | Task 1: removed card (`sendCard`, `phoneCard`), handoff, teach, voice picker, several computers; pair command is `pnpm owner:pair`. Task 2: rewritten against `VoiceTransport` (spec D2): no LiveKit room, token, data topics, byte streams or relay packets (`TokenResponse`, `readTokenResponse`, `controlPacket`, `speechPacket`, `fromRelay` gone); one utterance → `sendUtterance`, events → cues, reply text, queued speech (half duplex), approvals, Stop; injectable transport, audio, store and approvals, iOS side effects only when `system`. Kept from upstream: mute/AirPods/echo handling, interruption recovery, reconnect backoff, Live Activity, notification-tap fix, plain-word errors. Task 8: transport `HTTPSTransport`; pairing (`/phone/pair`) and the key (`/phone/key`) go through the transport; shows what was heard, keeps the turn id, follows `.link(up:)`, fetches offered files into the inbox. Task 9: decisions through `ApprovalCenter.decide`. iOS review M2: reply speech downloads run beside the event stream and play in arrival order; Stop and a cut-in drop downloads still in flight |
| `BossVoice/Pairing.swift` | `Nick/Pairing.swift` | Removed the card flag (`cardOK`, `cardAllowed`) and `PairingBook`; the Keychain holds one `Pairing`. Task 2: `tokenRequest` (the LiveKit token) removed. Task 8: request builders moved into `HTTPSTransport`; `readPairResponse` moved here. iOS review m3: only https on a `*.ts.net` name pairs (`m=lan`, raw addresses and other hosts refused); fingerprint pinning (`certMatches`) removed |
| `BossVoice/PairView.swift` | `Nick/PairView.swift` | Words for gandalf: the Mac, Tailscale, `pnpm owner:pair`; "Add a computer" → "Pair again" |
| `BossVoice/Info.plist` | `Nick/Info.plist` | Siri comment renamed. Task 2: `CFBundleDocumentTypes` ("Open in" for any file) removed with file sending. iOS review m3: the ATS exception (`NSAllowsArbitraryLoads`) removed: ATS is on |
| `BossVoice/ToggleMuteIntent.swift` | `Nick/ToggleMuteIntent.swift` | Renamed (`NickShortcuts`); Siri comment says Nick |
| `BossVoice/Approvals.swift` | `Nick/Approvals.swift` | Task 2: `ApprovalCard(request:)` and `ApprovalCenter.show(_:)` for the server's `ApprovalRequest`. Task 9: the card is built only from the event's `request` and `what_runs`; approve signs exactly `ApprovalRequest.signedBytes`; decisions go to `decide` (a `TransportDecision`); the relay message format (`ApprovalMessage`, `approval_request` parsing) removed; server refusals settle the card |
| `BossVoice/ApprovalSheet.swift` | `Nick/ApprovalSheet.swift` | Task 9: shows what runs and the tier; Approve greys out by the phone's clock (no auto-close); a settled request offers only Close |
| `BossVoice/AudioMix.swift` | `Nick/AudioMix.swift` | Task 2: `import LiveKit` and `applyTalkOver` (LiveKit ducking) removed; "talk over" Off now holds replies on the phone |
| `BossVoice/ControlIntents.swift` | `Nick/ControlIntents.swift` | Unchanged |
| `BossVoice/CueAudio.swift` | `Nick/CueAudio.swift` | Task 2: comments say DeviceAudio, not LiveKit |
| `BossVoice/Feedback.swift` | `Nick/Feedback.swift` | Unchanged |
| `BossVoice/ListeningAttributes.swift` | `Nick/ListeningAttributes.swift` | Renamed (comment) |
| `BossVoice/MuteController.swift` | `Nick/MuteController.swift` | Comment: upstream build number, no product name. `reconnectDelay` is also the event stream's backoff (Task 8) |
| `BossVoice/Orb.swift` | `Nick/Orb.swift` | Task 2: `OrbMode.stopped` (grey, drawn like offline); comments say DeviceAudio |
| `BossVoice/Pebble.swift` | `Nick/Pebble.swift` | Unchanged |
| `BossVoice/ShowInbox.swift` | `Nick/ShowInbox.swift` | Task 2: comment only. Task 8: `inboxFileName(id:name:)` for files fetched with `GET /phone/files/:id` |
| `BossVoice/StatusCue.swift` | `Nick/StatusCue.swift` | Comments only (no LiveKit; the server's status event) |
| `BossVoice/Upload.swift` | `Nick/Upload.swift` | Unchanged |
| `BossVoice/Assets.xcassets/` (`Contents.json`, `AppIcon.appiconset/Contents.json`, `icon-1024.png`) | `Nick/Assets.xcassets/` | Unchanged. The icon is Handby's orange orb (no text or logo); kept until Bobby picks one |
| `BossVoice/Fonts/` (`DMSans.ttf`, `Fraunces.ttf`, `OFL-DMSans.txt`, `OFL-Fraunces.txt`) | `Nick/Fonts/` | Unchanged (SIL OFL 1.1) |
| `BossVoice/Sounds/cue-*.wav` (9 files) | `Nick/Sounds/` | Unchanged |
| `BossVoiceWidgets/Info.plist` | `NickWidgets/Info.plist` | Renamed (comment) |
| `BossVoiceWidgets/ListeningLiveActivity.swift` | `NickWidgets/ListeningLiveActivity.swift` | Renamed (`NickWidgets`) |
| `BossVoiceTests/ApprovalTests.swift` | `NickTests/ApprovalTests.swift` | Renamed. Task 9: rewritten around the shared vector `tests/fixtures/phone/approval_vector.json` (signed bytes, its signature, approve signs exactly those bytes, decline unsigned, expired not approvable) |
| `BossVoiceTests/AudioMixTests.swift` | `NickTests/AudioMixTests.swift` | Renamed |
| `BossVoiceTests/ComputersTests.swift` | `NickTests/LinkStatusTests.swift` | Renamed; the several-computers tests replaced by one-pairing tests; a 401 forgets via `forgetIfUnauthorized` |
| `BossVoiceTests/FeedbackTests.swift` | `NickTests/FeedbackTests.swift` | Renamed |
| `BossVoiceTests/LinkSafetyTests.swift` | `NickTests/LinkSafetyTests.swift` | Renamed. Task 2: `fromRelay` test removed (no relay participant). iOS review m3: the link points at a `*.ts.net` name; other hosts are not offered |
| `BossVoiceTests/MuteControllerTests.swift` | `NickTests/MuteControllerTests.swift` | Renamed; slug test uses "Nick Voice". Task 2: relay pause-packet test removed |
| `BossVoiceTests/MuteEchoTests.swift` | `NickTests/MuteEchoTests.swift` | Renamed; comment says "upstream port" |
| `BossVoiceTests/NotificationTapTests.swift` | `NickTests/NotificationTapTests.swift` | Renamed |
| `BossVoiceTests/PairingTests.swift` | `NickTests/PairingTests.swift` | Renamed; `MemoryStore` holds one pairing. Task 2: token tests replaced by `forgetIfUnauthorized`; relay Stop-packet test removed. Task 8: the request-body test moved to `HTTPSTransportTests`. iOS review m3: LAN and pinning tests replaced by "only `*.ts.net` pairs" |
| `BossVoiceTests/ShowInboxTests.swift` | `NickTests/ShowInboxTests.swift` | Renamed |
| `BossVoiceTests/StatusCueTests.swift` | `NickTests/StatusCueTests.swift` | Renamed |
| `BossVoiceTests/UploadTests.swift` | `NickTests/UploadTests.swift` | Renamed |
| `codemagic.yaml` (repo root) | `/codemagic.yaml` (gandalf root) | `shared-testflight` split into `ios-test` (push of `lane/phone*`, unsigned) and `ios-testflight` (manual, signed through an integration named only); names from `naming.env`; no ids, groups `app_ids`/`app_signing` and the numeric `APP_ID` dropped (build number = Codemagic's counter). iOS review m6: `ios-test` runs only when `native/ios/**` or `codemagic.yaml` changed, on a simulator created and booted by its UDID, and keeps `build/logs` (xcodebuild log, zipped result bundle, simulator logs) |

## New here (not from upstream)

| File | What |
|---|---|
| `Nick/VoiceTransport.swift` | Task 2: the `VoiceTransport` protocol and `PhoneEvent`, `ApprovalRequest` (spec D6), `TransportDecision`. Task 8: the seam follows the contract as built (`pair`, `registerKey`, `sendUtterance` → `Heard`, `fetchFile`; `status` carries `turn_id`; `.link(up:)`), `PairingError` moved here, `OfflineTransport` removed. Task 9: `ApprovalRequest(request:whatRuns:)` keeps the event's `request` string verbatim; `signedBytes` = UTF-8(request + "\napprove") |
| `Nick/HTTPSTransport.swift` | Task 8: the app's transport (Foundation only): Bearer on every call but pair, 401 → unauthorized, SSE with reconnect backoff 1, 2, 4 … 30 s, WAV upload, speech and file fetch |
| `Nick/PhoneEvents.swift` | Task 8: pure `text/event-stream` parser (`SSEParser`) and `PhoneEvent(sse:)` |
| `Nick/Utterance.swift` | Task 2: `VoiceAudio` (the mic/speaker seam), `WAV.encode` (16 kHz mono 16-bit), `UtteranceDetector` (end of speech after 0.8 s quiet, 0.3 s minimum voice, 30 s cap; pure) |
| `Nick/DeviceAudio.swift` | Task 2: AVAudioEngine capture → 16 kHz WAV per utterance (0.3 s pre-roll), AVAudioPlayer playback with level metering, restart after interruptions |
| `NickTests/FakeTransport.swift` | Task 2: `FakeTransport` and `FakeAudio`. iOS review M2: speech downloads that hang until released |
| `NickTests/HTTPSTransportTests.swift` | Task 8: `URLProtocol` stubs for every route; SSE parsing; backoff; 401; `SSEParserTests` |
| `NickTests/VoiceSessionTests.swift` | Task 2: utterance → thinking → reply; Stop sets the orb and drops queued audio; approval shows the sheet and decides; plus `PhoneMessageTests`. Task 8: heard text, link state, files, pairing, key, 401 on the stream. iOS review M2: a hung speech download holds up nothing; arrival order; cut-in |
| `NickTests/UtteranceTests.swift` | Task 2: WAV header and samples, end-of-speech rules |

## Not taken

| Upstream | Why |
|---|---|
| `BossVoice/CardEntry.swift`, `BossVoiceTests/CardEntryTests.swift` (incl. `CardTrustTests`) | Invariant 6: no card entry at all |
| `BossVoiceTests/HandoffTests.swift` | Handoff to the computer's speaker is not taken (spec D7) |
| `BossVoiceTests/VoicePickerTests.swift` | The voice picker picks Handby's local Kokoro voices (not taken, spec take/leave table); its teach-a-task packet goes with "learn" |
| `BossVoice/PinnedTrust.swift` (taken in Task 1, removed in the iOS review fix) | LAN certificate pinning: LAN pairing is refused and ATS is on (spec D3, review m3) |
| `make_sounds.py` | Python generator for the cue sounds; the generated WAVs are taken as they are (no Python in the app) |
| `codemagic.yaml` workflow `macos-install-e2e` | Handby's Python PC installer |

"Phone calls" (spec D7): upstream's `ios/` has no phone-call feature. `CXCallObserver` in `VoiceSession` only
notices a phone call ending so the audio can recover (`AudioRecovery`); it is kept.
