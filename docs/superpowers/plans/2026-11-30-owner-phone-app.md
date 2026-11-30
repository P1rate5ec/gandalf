# Owner phone app (from Handby) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repo the orchestrator runs it with the team (qa writes RED, coder implements, a fresh Opus reviews), per `docs/sessions/RESUME-PROMPT.md`.

**Goal:** The owner talks to his assistant from an iPhone app forked from Handby's, approves risky acts with Face ID, and can stop everything from the phone.

**Architecture:** Handby's `ios/` is forked into `native/ios/` (UI kept and refined; LiveKit replaced by an HTTPS turn transport). A new owner-world process `owner:phone` (`src/owner/phone/`) serves pairing, voice turns, an SSE event stream, signed approvals and Stop, on top of the existing owner agent, `voice_desk` and approvals. Approvals gain tiers; tier 2 is a Secure Enclave signature verified with `node:crypto`.

**Tech Stack:** TypeScript (Fastify, Drizzle, vitest, `node:crypto`), PostgreSQL migration, Swift 5 / SwiftUI / iOS 18 / XcodeGen / XCTest.

**Spec:** `docs/superpowers/specs/2026-11-30-owner-phone-app-design.md` (decisions D1 to D7). Upstream reference: `~/Documents/handby-upstream` at `ddb3507` (read-only; never edit, never run its installers).

## Global Constraints

- CLAUDE.md invariants 1 to 13 hold. Above all: 1 (owner world only; nothing in `src/receptionist` or `src/tools/public` imports `src/owner/phone`), 3 (typed tools, read-back), 6 (no card data: Handby's `CardEntry.swift` and `/card*` are not ported), 8 (no push, deploy, account), 12 (only Bobby pairs a phone).
- No new npm package. ECDSA P-256 verify, SHA-256, random codes and SSE use `node:crypto` and Fastify. Any package needs Bobby and an edit of the allow-list in `docs/architecture.md`.
- iOS: deployment target `18.0`, Swift `5.0`, iPhone only, portrait, XcodeGen from `native/ios/project.yml`; no `.xcodeproj` committed. The LiveKit package (`client-sdk-swift` 2.19.0) is removed, not kept.
- The product name, slug and bundle id prefix live only in `native/ios/naming.env`: `APP_NAME=Nick`, `APP_SLUG=nick`, `BUNDLE_ID=com.example.nick` (Bobby changes it before a device install).
- Pairing code: 128-bit random, valid 600 s, single use, stored as SHA-256. Device secret: 256-bit random, shown once in the pairing answer, stored only as SHA-256. One phone at a time; pairing a second one is refused until the first is removed at the Mac.
- Signed approval bytes: `canonicalJson({v:1, approval_id, payload_sha256, summary, tier, nonce, expires_at, device_id}) + "\napprove"`, UTF-8; ECDSA P-256 / SHA-256; DER signature, base64 on the wire; `key_id` = first 8 bytes of SHA-256 of the 65-byte X9.63 public key, as hex. `canonicalJson` is `src/domain/owner_agent/canonical.ts`.
- Tier 2 approval lifetime 120 s; tier 1 keeps today's rules. Tier 2 floor actions (spec D5): money, sending to a customer, bulk delete, credentials, Mac control on, typing private-field text. Unknown action: tier 2.
- `owner:phone` binds `127.0.0.1` by default; `Host` must equal `OWNER_PHONE_HOST` exactly; every route but `/phone/pair` and `/healthz` needs `Authorization: Bearer <device secret>`; constant-time compare of SHA-256; 5 failed auths per minute per address, then 429.
- Migrations: one lane at a time. `0019` belongs to F-01; this plan's migration takes the next free number at the time it merges, after the CTO's ruling.
- Gates: targeted `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 <files>`; `pnpm check:fast` per unit; full `pnpm check` and `pnpm test:pg` under `lockf -k /tmp/agent-team-gate.lock` for a merge candidate only. iOS builds and tests run on **Codemagic** (Bobby 2026-11-30: "we can use codemagic ... dont need xcode"; this Mac has only the Command Line Tools, which cannot build iOS). `codemagic.yaml` at the repo root (Codemagic reads only that path) has workflow `ios-test`: `xcodegen` in `native/ios`, then `xcodebuild test -scheme Nick -destination 'platform=iOS Simulator,name=iPhone 16'`, unsigned, triggered by a push of a `lane/phone*` branch; and workflow `ios-testflight`, manual only, signed with Bobby's App Store Connect integration. Each iOS run therefore needs a CTO-approved push. Until Bobby has connected Codemagic, iOS tasks stop at "written, not built" and say so (invariant 9). Batch iOS changes so one push tests several tasks; keep pure logic (signing bytes, view models, SSE parsing) in files the tests can reach without UI.
- Reviews: Tasks 4, 5, 6, 7 and 10 are on the never-list (auth, permissions, migrations): a fresh Opus security reviewer who wrote none of the code.

## Review Focus

- A captured approval signature sent twice, or sent for another approval: the second is refused (`already_decided` / `bad_signature`); pinned in Task 6.
- The phone is removed, or Stop is pressed, while an approval is open: the open approval can no longer be approved; pinned in Tasks 6 and 10.
- What the phone showed differs from what runs: the signature covers `payload_sha256`, and execution re-checks the row's hash; pinned in Task 6.
- The network drops mid-utterance or mid-reply: no half-sent text reaches the agent; the turn is dropped and the owner is asked again; pinned in Task 5.
- The phone clock is wrong: expiry is judged only by the server clock; pinned in Task 6.

---

## Phase 0: Bobby's gates and the record (orchestrator, no code)

### Task 0: Decisions and the Bobby list

**Files:** Modify `knowledge/decisions.md` (append), `docs/limitations.md` (append rows), session log.

- [ ] **Step 0:** Cut `lane/phone` from `origin/k1/kernel` and bring this plan and its spec over from local commit on `lane/td-openrouter` (`git checkout lane/td-openrouter -- docs/superpowers/specs/2026-11-30-owner-phone-app-design.md docs/superpowers/plans/2026-11-30-owner-phone-app.md` inside the lane worktree), as the lane's first commit.
- [ ] **Step 1:** Append D1 to D7 from the spec as the next free D-numbers, each marked "default, Bobby may overrule".
- [ ] **Step 2:** `team-msg needs-bobby` once, with: ask Peeyush; connect the gandalf GitHub repo to Codemagic (his account; free tier first) so `ios-test` can run; later, an Apple Developer account, bundle id and the App Store Connect integration in Codemagic for TestFlight; later, Tailscale and `tailscale serve`; D2 (no LiveKit) and D7 (UI defaults) to confirm or change.
- [ ] **Step 3:** Commit (docs only). Do not wait: Tasks 1 to 7 need none of these answers.

## Phase 1: The fork

### Task 1: Copy the app into `native/ios/` with provenance and one naming file

**Files:**
- Create: `native/ios/` (copy of upstream `ios/` at `ddb3507`), `native/ios/LICENSE` (upstream Apache-2.0), `native/ios/NOTICE`, `native/ios/PROVENANCE.md`, `native/ios/naming.env`, `codemagic.yaml` (from upstream's `shared-testflight` workflow, split into `ios-test` and manual `ios-testflight`; the Python `macos-install-e2e` workflow is not taken; names from `naming.env`, no ids or secrets in the file)
- Modify: `native/ios/project.yml` (read `naming.env`), `native/ios/*/Info.plist`, Swift strings that say "Handby" or `handby admin pair`
- Test: `tests/unit/native/ios_fork.test.ts`

**Interfaces:** Produces the app targets `Nick`, `NickWidgets`, `NickTests` and the URL scheme `nick://`.

- [ ] **Step 1: Write the failing test** `tests/unit/native/ios_fork.test.ts`:
  - `it("has the licence, notice and provenance")`: the three files exist; `NOTICE` contains `Peeyush Meher` and `ddb3507`.
  - `it("names the product in one place")`: no file under `native/ios/` except `PROVENANCE.md`, `NOTICE` and `LICENSE` matches `/handby/i`.
  - `it("keeps no card entry and no LiveKit")`: no `CardEntry.swift`; `project.yml` has no `livekit`; no Swift file imports `LiveKit`.
  - `it("pins the platform")`: `project.yml` has `iOS: "18.0"` and `TARGETED_DEVICE_FAMILY: "1"`.
  - `it("builds on codemagic without secrets in the file")`: `codemagic.yaml` has workflows `ios-test` (trigger: push, branch pattern `lane/phone*`, no signing step) and `ios-testflight` (no trigger, manual); `pnpm secrets` finds nothing in it.
- [ ] **Step 2:** Run it: FAIL (no `native/ios`).
- [ ] **Step 3:** Copy, add the three files, move the names into `naming.env`, delete `CardEntry.swift`, `CardEntryTests.swift` and the handoff/learn/calls code paths. Leave LiveKit code in place for Task 2 but drop the package from `project.yml` only in Task 2 (this test's LiveKit lines are marked `it.todo` until Task 2 lands, then switched on there).
- [ ] **Step 4:** Run it: PASS (except the todo). `pnpm boundaries` and `biome check native/ios` unaffected (biome ignores Swift; confirm).
- [ ] **Step 5:** Commit `feat(phone): fork Handby's iOS app into native/ios (ddb3507), named in one place`.

### Task 2: A `VoiceTransport` seam with a fake, LiveKit removed

**Files:**
- Create: `native/ios/Nick/VoiceTransport.swift`, `native/ios/NickTests/FakeTransport.swift`
- Modify: `native/ios/Nick/VoiceSession.swift` (talks only to `VoiceTransport`), `project.yml` (drop LiveKit)
- Test: existing upstream logic tests (`PairingTests`, `StatusCueTests`, `MuteControllerTests`, `ApprovalTests`, `ShowInboxTests`, `UploadTests`, `FeedbackTests`) plus `NickTests/VoiceSessionTests.swift`

**Interfaces:** Produces
```swift
protocol VoiceTransport: AnyObject {
    func connect(base: URL, secret: String) async throws
    func sendUtterance(wav: Data) async throws -> String          // returns turn id
    func sendText(_ text: String) async throws -> String
    func events() -> AsyncThrowingStream<PhoneEvent, Error>         // status, reply, approval, file
    func fetchSpeech(turnID: String) async throws -> Data           // WAV
    func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws
    func stop() async throws
    func resume(keyID: String, signature: Data) async throws
}
enum PhoneEvent { case status(String, label: String?), reply(turnID: String, text: String), approval(ApprovalRequest), file(id: String, name: String), stopped, resumed }
```
- [ ] **Step 1:** `VoiceSessionTests`: with `FakeTransport`, an utterance yields `thinking` then the reply text; a `stopped` event sets the orb to the stopped mode and drops queued audio; an `approval` event shows the sheet.
- [ ] **Step 2:** Run on Codemagic `ios-test` (push of the lane after the CTO's APPROVED): FAIL. Until Codemagic is connected, record "not built".
- [ ] **Step 3:** Rewrite `VoiceSession` against the protocol; capture 16 kHz mono WAV per utterance (tap-to-talk and end-of-speech, as the orb does now); remove LiveKit; flip Task 1's todo.
- [ ] **Step 4:** Codemagic `ios-test`: all upstream logic tests plus the new ones pass.
- [ ] **Step 5:** Commit.

## Phase 2: The server (`owner:phone`)

### Task 3: The contract, written down and pinned

**Files:** Create `docs/phone/contract.md`, `tests/contract/phone_contract.test.ts`.

**Interfaces:** Produces these routes (all JSON unless noted; Bearer = device secret):

| Route | Auth | Body / answer |
|---|---|---|
| `POST /phone/pair` | code in body | `{code, device_name, key_id, pub}` → `{device_id, secret, name}` |
| `POST /phone/key` | Bearer | `{key_id, pub}` → `{ok}`; 409 if a different key is registered |
| `POST /phone/hear` | Bearer | `audio/wav` ≤ `MAX_WAV` → `{turn_id, text}` |
| `POST /phone/say` | Bearer | `{text}` ≤ 2000 chars → `{turn_id}` |
| `GET /phone/events` | Bearer | SSE: `status`, `reply`, `approval`, `file`, `stopped`, `resumed` |
| `GET /phone/speech/:turn_id` | Bearer | `audio/wav`, 404 after 10 minutes |
| `GET /phone/files/:id` | Bearer | the file; only ids sent on this device's stream |
| `POST /phone/approvals/:id` | Bearer | `{decision:"approve"|"decline", key_id?, signature?}` |
| `POST /phone/stop` | Bearer | `{}` → `{stopped:true}` |
| `POST /phone/resume` | Bearer | `{key_id, signature}` over the resume request |

- [ ] Steps: contract test lists each route, method and auth rule against the app's route table (fails until Task 5); commit the doc and the RED test.

### Task 4: Pairing and devices (migration)

**Files:**
- Create: migration `src/db/migrations/00NN_phone_devices.sql` (number per the CTO), `src/services/owner/phone_devices.ts`, `src/cli/owner_pair.ts`
- Modify: `src/db/schema_ownerside.ts`, `package.json` (`"owner:pair": "tsx src/cli/owner_pair.ts"`; hot file, fyi first)
- Test: `tests/unit/owner_agent/phone_pairing.test.ts`, `tests/pg/phone_devices.pg.test.ts`

**Interfaces:** Produces
`startPairing(deps): Promise<{code: string; expires_at: Date; qr_url: string}>`,
`completePairing(deps, {code, device_name, key_id, pub}): Promise<{device_id: string; secret: string} | {refused: "bad_code"|"expired"|"used"|"already_paired"|"bad_key"}>`,
`deviceBySecret(deps, secret): Promise<Device | null>`, `removeDevice(deps, device_id, by: "mac")`.
Table `phone_devices(id uuid, name text, secret_sha256 bytea unique, key_id text, pub bytea, created_at, removed_at)`; table `phone_pair_codes(code_sha256 bytea pk, expires_at, used_at)`.

- [ ] **Step 1: Failing tests:** a code works once (`used` the second time); after 600 s `expired`; only `code_sha256` and `secret_sha256` are stored (scan the rows for the raw values: none); a second pairing while one device is active is `already_paired`; `pub` must be 65 bytes starting `0x04` and `key_id` must match it (`bad_key`); `owner_pair` refuses without a TTY and prints the QR to the terminal only (no file, no log line contains the code).
- [ ] **Steps 2 to 5:** run RED, implement, run GREEN (`test:pg` under the gate lock), commit. Fresh Opus security review before merge.

### Task 5: The phone server

**Files:**
- Create: `src/owner/phone/app.ts`, `src/owner/phone/events.ts`, `src/cli/owner_phone_server.ts`
- Modify: `package.json` (`"owner:phone": "tsx src/cli/owner_phone_server.ts"`), `scripts/check_import_boundaries.ts` rules if the new folder needs listing
- Test: `tests/unit/http/owner_phone_app.test.ts`, plus Task 3's contract test going GREEN

**Interfaces:** Consumes Task 4's `deviceBySecret`, the owner agent's `OwnerChat.run(text)` path used by `owner_server`, `deps.voice.transcribe/synthesize`, `voice_desk`. Produces `buildPhoneApp(deps, {host}): FastifyInstance`.

- [ ] **Step 1: Failing tests:** wrong `Host` → 421; no or wrong Bearer → 401, sixth failure in a minute → 429; a removed device → 401; `/phone/hear` with a truncated WAV → 400 and nothing reaches the agent; a `say` produces `status thinking`, then `reply` on the stream, and `GET /phone/speech/:turn_id` returns a WAV; a receptionist import of `src/owner/phone` fails `pnpm boundaries`.
- [ ] **Steps 2 to 5:** RED, implement, GREEN, commit. Security review.

### Task 6: Signed approvals (tier 2)

**Files:**
- Create: `src/domain/owner_agent/approval_signature.ts` (pure), `src/domain/owner_agent/approval_tiers.ts` (pure)
- Modify: `src/owner/approvals.ts` (tier on propose; `decided_via: "phone_signed"`), migration in Task 4's file or the next (`owner_agent_approvals.tier smallint not null default 1`, `nonce text`)
- Test: `tests/unit/owner_agent/approval_signature.test.ts`, `tests/unit/owner_agent/approval_tiers.test.ts`, `tests/pg/approvals_signed.pg.test.ts`

**Interfaces:** Produces
`signedBytes(req: SignedRequest): Buffer`,
`verifyApproval(pub: Buffer, req: SignedRequest, signatureDer: Buffer): boolean`,
`tierFor(action: OwnerActionKind): 0 | 1 | 2 | 3`.

- [ ] **Step 1: Failing tests** (test vectors made with a P-256 key generated in the test by `crypto.generateKeyPairSync("ec", {namedCurve: "P-256"})`, exported raw):
  - a valid signature over `signedBytes(req)` verifies; flipping one byte of `summary`, `payload_sha256`, `tier` or `expires_at` fails;
  - a signature for approval A does not approve approval B (`bad_signature`);
  - deciding the same approval twice: the second answer is `already_decided` and nothing runs twice;
  - an approval past `expires_at` by the server clock is `expired`, whatever the phone says;
  - an approval of tier 2 answered by a spoken yes is refused (`needs_phone`); tier 3 answered from the phone is refused (`at_the_mac`);
  - after `removeDevice`, an open approval cannot be approved by that device;
  - `tierFor`: `send_estimate`, `payment`, `delete_contacts`, `computer_control_on`, `type_private_text` → 2; `change_tiers` → 3; an unknown kind → 2.
- [ ] **Steps 2 to 5:** RED, implement (`crypto.verify("sha256", bytes, {key, dsaEncoding: "der"}, sig)`, key from JWK built from the X9.63 point), GREEN, commit. Security review.

### Task 7: Tiers wired into the owner's acts (closes D-134 gap 2)

**Files:** Modify `src/owner/compose.ts`, `src/domain/computer_use/policy.ts` callers, the owner tools that send, pay or delete. Test: `tests/unit/computer_use/private_text_tier.test.ts`, `tests/unit/owner_agent/tiers_wired.test.ts`.

- [ ] **Step 1:** Failing tests: typing text that came from a secure or private field into a page proposes a tier-2 approval showing the text and the target; "send that estimate to Dana" proposes tier 2; turning Mac control on proposes tier 2; with no phone paired, tier 2 falls back to "do it at the Mac" (tier 3 behaviour), never to a spoken yes.
- [ ] **Steps 2 to 5:** RED, implement, GREEN, commit. Security review. Coordinate with `lane/up-sec` (D-134 lives there): rebase on it if it has merged; otherwise the CTO rules the order.

## Phase 3: The app on the new transport

### Task 8: `HTTPSTransport`

**Files:** Create `native/ios/Nick/HTTPSTransport.swift`; Test `NickTests/HTTPSTransportTests.swift` (with `URLProtocol` stubs).
- [ ] Tests: Bearer header on every call but `pair`; SSE lines parse into `PhoneEvent`s, a dropped stream reconnects with backoff (1, 2, 4 … 30 s); a 401 sends the app to the pairing screen; WAV upload uses `audio/wav`. Then implement, build, commit.

### Task 9: Approval sheet on signed decisions

**Files:** Modify `native/ios/Nick/ApprovalSheet.swift`, `Approvals.swift`; Test `NickTests/ApprovalTests.swift` (extend upstream's).
- [ ] Tests: the sheet shows only fields parsed from the request (`summary`, `tier`, what runs); approve signs exactly `signedBytes` (same vector as Task 6, shared as a JSON fixture in `tests/fixtures/phone/approval_vector.json` read by both test suites); decline sends no signature; an expired request cannot be approved. Implement, build, commit.

### Task 10: Stop and resume

**Files:** Modify `src/owner/phone/app.ts`, `src/owner/compose.ts`; `native/ios/Nick/NickApp.swift`. Test: `tests/unit/http/owner_phone_stop.test.ts`, `NickTests/StopTests.swift`.
- [ ] Tests: `POST /phone/stop` stops every running task, makes Mac control refuse (same effect as `var/owner_computer_off`), and voids open approvals; it works when the voice side is down; `resume` needs a valid signature over `{v:1, action:"resume", nonce, expires_at, device_id}`; the phone's Stop button and "stop stop stop" both call it. Implement, GREEN, commit. Security review.

## Phase 4: Refine the UI

### Task 11: Owner screens

**Files:** Create `native/ios/Nick/WaitingView.swift`, `TodayView.swift`; Modify `NickApp.swift`, `Pebble.swift` (colours only if Bobby asks). Test: `NickTests/WaitingViewModelTests.swift`.
- [ ] Before coding, show Bobby a screenshot set of today's (forked) screens and the three proposed ones, taken in the `ios-test` run (`xcrun simctl io booted screenshot`, kept as Codemagic artifacts); take his changes as a written list in the session log.
- [ ] Tests on the view models: "Waiting on you" lists open approvals newest first with tier badges; "Today" shows the briefing text from `/phone/say "morning briefing"` style call or a dedicated event (decide with Bobby); empty states have text. Implement, build, screenshots, commit.

## Phase 5: On the real phone (Bobby)

### Task 12: Device run (Bobby's steps, the team writes the runbook)

**Files:** Create `docs/runbooks/phone_app.md`.
- [ ] Runbook: Codemagic `ios-testflight` run (Bobby starts it) with his signing integration, then TestFlight on his iPhone; `tailscale serve` to `owner:phone`; `pnpm owner:pair` at the Mac; scan; first call; a tier-2 approval end to end; Stop. Every step marked who does it. Claim only "tested in simulation" until Bobby has run it (invariant 9).
