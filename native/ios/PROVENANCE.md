# Provenance of `native/ios`

Source: Handby by Peeyush Meher, <https://github.com/Peeyushmeher/handby>, folder `ios/` at commit
`ddb3507` (`ddb35079105c7e91548e1e8424597d7d5a1e5c3f`, 2026-11-30), Apache-2.0 (`LICENSE` here is upstream's).
Copied from the read-only clone `~/Documents/handby-upstream` on 2026-11-30 (plan
`docs/superpowers/plans/2026-11-30-owner-phone-app.md`, Task 1; spec D1 and D7). Nothing upstream was edited.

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
| `project.yml` | `project.yml` | Rewritten around `naming.env` (above); targets `BossVoice*` → `Nick*`; Handby CLI comment removed; Face ID text says "your assistant" |
| `BossVoice/BossVoiceApp.swift` | `Nick/NickApp.swift` | Renamed; removed teach-a-task, handoff note and Use phone/Use computer buttons, card entry, voice picker, the computers list (Settings shows the one paired computer with Pair again and Forget) |
| `BossVoice/VoiceSession.swift` | `Nick/VoiceSession.swift` | Removed card (`sendCard`, `phoneCard`), handoff, teach, voice picker, several computers; pair command is `pnpm owner:pair` |
| `BossVoice/Pairing.swift` | `Nick/Pairing.swift` | Removed the card flag (`cardOK`, `cardAllowed`) and `PairingBook`; the Keychain holds one `Pairing` |
| `BossVoice/PairView.swift` | `Nick/PairView.swift` | Words for gandalf: the Mac, Tailscale, `pnpm owner:pair`; "Add a computer" → "Pair again" |
| `BossVoice/Info.plist` | `Nick/Info.plist` | Two comments renamed (no Handby, no BossVoice) |
| `BossVoice/ToggleMuteIntent.swift` | `Nick/ToggleMuteIntent.swift` | Renamed (`NickShortcuts`); Siri comment says Nick |
| `BossVoice/Approvals.swift` | `Nick/Approvals.swift` | Unchanged |
| `BossVoice/ApprovalSheet.swift` | `Nick/ApprovalSheet.swift` | Unchanged |
| `BossVoice/AudioMix.swift` | `Nick/AudioMix.swift` | Unchanged |
| `BossVoice/ControlIntents.swift` | `Nick/ControlIntents.swift` | Unchanged |
| `BossVoice/CueAudio.swift` | `Nick/CueAudio.swift` | Unchanged |
| `BossVoice/Feedback.swift` | `Nick/Feedback.swift` | Unchanged |
| `BossVoice/ListeningAttributes.swift` | `Nick/ListeningAttributes.swift` | Renamed (comment) |
| `BossVoice/MuteController.swift` | `Nick/MuteController.swift` | Comment: upstream build number, no product name |
| `BossVoice/Orb.swift` | `Nick/Orb.swift` | Unchanged |
| `BossVoice/Pebble.swift` | `Nick/Pebble.swift` | Unchanged |
| `BossVoice/PinnedTrust.swift` | `Nick/PinnedTrust.swift` | Unchanged |
| `BossVoice/ShowInbox.swift` | `Nick/ShowInbox.swift` | Unchanged |
| `BossVoice/StatusCue.swift` | `Nick/StatusCue.swift` | Renamed (comment) |
| `BossVoice/Upload.swift` | `Nick/Upload.swift` | Unchanged |
| `BossVoice/Assets.xcassets/` (`Contents.json`, `AppIcon.appiconset/Contents.json`, `icon-1024.png`) | `Nick/Assets.xcassets/` | Unchanged. The icon is Handby's orange orb (no text or logo); kept until Bobby picks one |
| `BossVoice/Fonts/` (`DMSans.ttf`, `Fraunces.ttf`, `OFL-DMSans.txt`, `OFL-Fraunces.txt`) | `Nick/Fonts/` | Unchanged (SIL OFL 1.1) |
| `BossVoice/Sounds/cue-*.wav` (9 files) | `Nick/Sounds/` | Unchanged |
| `BossVoiceWidgets/Info.plist` | `NickWidgets/Info.plist` | Renamed (comment) |
| `BossVoiceWidgets/ListeningLiveActivity.swift` | `NickWidgets/ListeningLiveActivity.swift` | Renamed (`NickWidgets`) |
| `BossVoiceTests/ApprovalTests.swift` | `NickTests/ApprovalTests.swift` | Renamed |
| `BossVoiceTests/AudioMixTests.swift` | `NickTests/AudioMixTests.swift` | Renamed |
| `BossVoiceTests/ComputersTests.swift` | `NickTests/LinkStatusTests.swift` | Renamed; the several-computers tests replaced by one-pairing tests |
| `BossVoiceTests/FeedbackTests.swift` | `NickTests/FeedbackTests.swift` | Renamed |
| `BossVoiceTests/LinkSafetyTests.swift` | `NickTests/LinkSafetyTests.swift` | Renamed |
| `BossVoiceTests/MuteControllerTests.swift` | `NickTests/MuteControllerTests.swift` | Renamed; slug test uses "Nick Voice" |
| `BossVoiceTests/MuteEchoTests.swift` | `NickTests/MuteEchoTests.swift` | Renamed; comment says "upstream port" |
| `BossVoiceTests/NotificationTapTests.swift` | `NickTests/NotificationTapTests.swift` | Renamed |
| `BossVoiceTests/PairingTests.swift` | `NickTests/PairingTests.swift` | Renamed; `MemoryStore` holds one pairing |
| `BossVoiceTests/ShowInboxTests.swift` | `NickTests/ShowInboxTests.swift` | Renamed |
| `BossVoiceTests/StatusCueTests.swift` | `NickTests/StatusCueTests.swift` | Renamed |
| `BossVoiceTests/UploadTests.swift` | `NickTests/UploadTests.swift` | Renamed |
| `codemagic.yaml` (repo root) | `/codemagic.yaml` (gandalf root) | `shared-testflight` split into `ios-test` (push of `lane/phone*`, unsigned) and `ios-testflight` (manual, signed through an integration named only); names from `naming.env`; no ids, groups `app_ids`/`app_signing` and the numeric `APP_ID` dropped (build number = Codemagic's counter) |

## Not taken

| Upstream | Why |
|---|---|
| `BossVoice/CardEntry.swift`, `BossVoiceTests/CardEntryTests.swift` (incl. `CardTrustTests`) | Invariant 6: no card entry at all |
| `BossVoiceTests/HandoffTests.swift` | Handoff to the computer's speaker is not taken (spec D7) |
| `BossVoiceTests/VoicePickerTests.swift` | The voice picker picks Handby's local Kokoro voices (not taken, spec take/leave table); its teach-a-task packet goes with "learn" |
| `make_sounds.py` | Python generator for the cue sounds; the generated WAVs are taken as they are (no Python in the app) |
| `codemagic.yaml` workflow `macos-install-e2e` | Handby's Python PC installer |

"Phone calls" (spec D7): upstream's `ios/` has no phone-call feature. `CXCallObserver` in `VoiceSession` only
notices a phone call ending so the audio can recover (`AudioRecovery`); it is kept.
