# Owner phone app: design (from Handby), 2026-11-30

Bobby, 2026-11-30: "make an implementation plan to integrate these parts of handby into gandalf and we can
duplicate and refine the ui my bro used". Handby is his brother Peeyush Meher's project,
github.com/Peeyushmeher/handby (Apache-2.0), read-only copy at `~/Documents/handby-upstream`, pinned at
`ddb3507`. The iPhone app is its `ios/` folder. Plan: `docs/superpowers/plans/2026-11-30-owner-phone-app.md`.

## Goal

The owner talks to his assistant from his iPhone, with Handby's app UI refined for gandalf. Risky acts
are approved with Face ID on the phone, and a Stop button on the phone halts everything, including Mac
control.

## What we take from Handby, and what we leave

| Part | Take? | Why |
|---|---|---|
| iPhone app UI: orb (`Orb.swift`), look (`Pebble.swift`, Fraunces + DM Sans), status cues (`StatusCue.swift`, `CueAudio.swift`, `Sounds/`), mute state machine (`MuteController.swift`), audio session (`AudioMix.swift`), Live Activity + App Intents, pairing screen, approval sheet, files inbox (`ShowInbox.swift`), feedback log | **Yes**, forked into `native/ios/` and refined | The part Bobby likes; gandalf has no phone app |
| Secure Enclave signing of the exact approval (`Approvals.swift` `EnclaveSigner`) and its tier model (docs/approvals.md) | **Yes**: Swift side forked, server side ported to TypeScript | Stronger than a spoken yes; closes D-134 gap 2 |
| Pairing design: one-time 128-bit code, 600 s, single use, hashed at rest; device secret in the Keychain, server keeps only its SHA-256; one phone at a time | **Yes**, ported to TypeScript | Sound and simple |
| Stop from the phone over HTTPS, working even when the voice side is down; resume needs a signed yes | **Yes** | Better than `touch var/owner_computer_off` |
| Codemagic build (`codemagic.yaml`: XcodeGen, simulator tests, TestFlight) | **Yes**, adapted | No Xcode on this Mac |
| LiveKit audio, the Python relay, the "safety helper" OS user, Deepgram, Kokoro | **No** (see D2) | New vendor, Python, plain `ws`, admin install |
| Card entry (`CardEntry.swift`, `/card*`), handoff, learn, phone calls, desktop control (`relay/desktop.py`) | **No** | Invariant 6 (card data); gandalf's own Mac driver is stronger |

## Decisions (recorded as D-entries by the orchestrator; Bobby can overrule any)

- **D1 Fork, not depend.** Copy `ios/` at `ddb3507` into `native/ios/` with Handby's `LICENSE`, a `NOTICE`
  naming Peeyush Meher and the source commit, and `PROVENANCE.md` listing every file taken and what was
  changed. Bobby asks Peeyush first (courtesy; the licence already allows it).
- **D2 Transport: HTTPS turns, not LiveKit.** The phone records one utterance (16 kHz mono WAV), uploads it,
  and plays the WAV reply, using gandalf's existing voice path (`deps.voice.transcribe` / `synthesize`,
  `src/owner/voice_desk.ts` single-utterance rules). Status, replies, approval requests and files arrive on
  one SSE stream. Cost: no full-duplex barge-in (the owner taps the orb to cut in). Gain: no new vendor, no
  Python helper, no plain `ws`, one security model. If Bobby wants streaming duplex later, LiveKit goes
  behind `src/adapters/` as its own plan.
- **D3 A separate owner-world process `owner:phone`** (`src/owner/phone/`, `src/cli/owner_phone_server.ts`),
  not new routes on `owner:server`. It binds `127.0.0.1` by default; the phone reaches it only through
  `tailscale serve` (HTTPS, `*.ts.net` certificate, so no certificate pinning), which Bobby sets up
  himself. The `Host` rule is the exact configured hostname. Invariant 1 holds: nothing in
  `src/receptionist` or `src/tools/public` imports it.
- **D4 Pairing is started only by Bobby** in a terminal (`pnpm owner:pair`, TTY required, prints the QR in
  the terminal). Invariant 12: no agent creates, reads or types the device secret.
- **D5 Approval tiers.** Every owner approval gets a tier: 0 auto (logged), 1 spoken yes (today's closed
  list, `src/domain/owner_agent/spoken.ts`), 2 Face ID signature from the paired phone, 3 at the Mac only.
  Tier 2 floor: money (payments, refunds, price changes, discounts), sending to a customer, deleting more
  than one record, anything touching credentials, turning Mac control on, and typing text read from the
  owner's private fields (D-134 gap 2). Tier 3: changing tiers, pairing or removing a phone from the
  phone. An unlisted action is tier 2. The table lives in one pure module.
- **D6 Signed bytes.** The phone signs `canonical_json(request) + "\napprove"` (UTF-8) with its Secure
  Enclave P-256 key; ECDSA over SHA-256, DER signature (Handby's exact scheme). `request` =
  `{v:1, approval_id, payload_sha256, summary, tier, nonce, expires_at, device_id}`, keys sorted, no
  spaces. The server verifies with `node:crypto` (no new package), against the key registered at pairing,
  once: a decided approval cannot be decided again, an expired one is refused, Stop voids open requests.
  Decline needs no signature.
- **D7 UI refinement (defaults until Bobby says otherwise).** Name `Nick` (one place: `native/ios/naming.env`),
  Handby's Pebble look kept, the orb kept. Added owner screens: "Waiting on you" (open approvals, each
  with summary, tier and what exactly runs), "Today" (the morning briefing), the last replies. Removed:
  card entry, handoff, learn, calls, the multi-computer picker.

## Non-goals (this plan)

No App Store release, no push notifications (APNs needs an Apple account and a server Bobby approves),
no Android, no LiveKit, no remote access other than Tailscale `serve`, no change to the receptionist.

## Bobby-only steps

Ask Peeyush; connect the gandalf repo to Codemagic (Bobby 2026-11-30: "we can use codemagic ... dont need
xcode"; iOS builds and simulator tests run there, as in Handby's own `codemagic.yaml`); an Apple Developer
account, the bundle id and Codemagic's App Store Connect integration for TestFlight; Tailscale on the Mac and the iPhone and `tailscale serve`; running `pnpm owner:pair`;
any push. The team builds and tests everything else in simulation and on the iOS Simulator.
