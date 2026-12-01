# Owner phone app: how Bobby puts it on his iPhone

**Status (invariant 9): written, tested in simulation only. Nothing here has run on a real phone.**
No Codemagic run, TestFlight install, `tailscale serve`, pairing, call or approval described below has
been done on real hardware or accounts. Every step is a claim to prove, not a result. Expect faults.

Plan: `docs/superpowers/plans/2026-11-30-owner-phone-app.md` (Task 12). Spec:
`docs/superpowers/specs/2026-11-30-owner-phone-app-design.md`. Decisions D-138 to D-149 in
`knowledge/decisions.md`. Server contract: `docs/phone/contract.md`.

Layer: the phone talks to `owner:phone`, an owner-world process on this Mac, over your private
Tailscale network. It never touches the public receptionist (invariant 1). Nothing here needs a real
customer call or message. Each step below says who does it. "Coming" marks a piece not built yet.

Legend: **Bobby** = only you (accounts, passwords, Touch ID or Face ID, pairing: invariants 8 and 12).
**Team** = an agent, already done or done on request. No agent creates, reads or types any login or
key (invariant 12). Never paste a key, token or password into chat, a log or a commit; say only where
it lives.

## 1. Before anything (Bobby)

1. Ask Peeyush (a courtesy: the app starts from Handby's `ios/`, Apache-2.0, so the licence already
   allows it; D-138).
2. Get an Apple Developer account (paid programme; TestFlight needs it). Bobby only.
3. Pick the app's bundle id (it must be an App ID in your account). Edit the one line `BUNDLE_ID=` in
   `native/ios/naming.env` (team can make that edit when you give the value; it is a name, not a
   secret). The widget extension uses `<bundle id>.widgets`; the signing step creates both.
   Names live only in that file (`APP_NAME`, `APP_SLUG`, `BUNDLE_ID`; D-144).

## 2. Codemagic and TestFlight

**Test run (Bobby connects once, then Team pushes):**
1. Bobby: sign in to Codemagic, add the gandalf repository through the GitHub app, granting this
   repository only. Codemagic reads `codemagic.yaml` at the repo root and shows two workflows.
2. `ios-test` (unsigned, simulator, nothing published) runs on every push of a `lane/phone*` branch.
   Team pushes only with the CTO's or Bobby's word (invariant 8). It proves XCTest on a simulator,
   not a real phone.

**TestFlight (Bobby only):**
3. In App Store Connect create an API key for Codemagic. In Codemagic, Team settings, Integrations,
   add the App Store Connect integration named exactly `nick_app_store`.
4. Create the environment group `nick_signing` in Codemagic holding the certificate private key that
   `fetch-signing-files --create` reads (names only here; the values stay in Codemagic).
5. Start workflow `ios-testflight` by hand (it has no trigger). It signs, builds the IPA, checks the
   widget extension is embedded, and uploads to TestFlight for internal testers (no Beta App Review).
6. On the iPhone: install TestFlight, accept the internal invite, install the app.

## 3. Tailscale (Bobby)

1. Install Tailscale on this Mac and on the iPhone; sign in to the same tailnet.
2. Serve the owner phone process over HTTPS inside the tailnet. Shape (placeholders, not real values):
   `tailscale serve --bg --https=443 http://127.0.0.1:<PORT>`
   where `<PORT>` is the port `owner:phone` listens on. Then read the name Tailscale gives it with
   `tailscale serve status` (looks like `<machine>.<tailnet>.ts.net`). Check your Tailscale version's
   exact flags; they change between releases. Do not use Funnel: the app must stay private.
3. Host rule: set `OWNER_PHONE_HOST` to that served name, **exactly** (same spelling, no scheme, no
   port unless the served name has one). The server answers 421 `wrong_host` to any other `Host`
   header. The process itself binds `127.0.0.1` only and is reached only through `tailscale serve`.

## 4. Start the server (Bobby, in a terminal)

1. Run `pnpm db:grant-runtime` once (and after any migration). It makes the phone tables writable
   only by the owner database role.
2. Run `pnpm owner:phone`. It **refuses to start** until step 1 has been done. Leave it running.
3. Check from the iPhone (Tailscale on) that `https://<served name>/healthz` answers `{"status":"ok"}`.

## 5. Pair the phone (Bobby, at the Mac, in your own terminal)

Only Bobby pairs (D-141, invariant 12), and only with the agent's Mac control off (D-148).

1. Turn the agent's Mac control off: `touch var/owner_computer_off`. (Saying "stop" does not set this
   flag yet: use the touch. Tier-2 turning it back on later is a Face ID act.)
2. Make sure no owner task is running. `owner:pair` refuses to start while Mac control is on or a task
   runs (D-148).
3. In your own terminal (not one the agent opened) run `pnpm owner:pair`. It needs a real terminal and
   shows a code and a QR.
4. **Coming (D-149):** it first asks for `sudo -v`: Touch ID if enabled, else your Mac password, typed
   by you. No agent ever has it; nothing is stored.
5. In the app, scan the QR or type the code within **10 minutes**. The code is single use.
6. **Coming (D-149):** the Mac prints the new key's fingerprint (`key_id`) and the phone shows the
   same. Compare them. If they differ, stop, run `pnpm owner:unpair`, and tell the team.
7. When done, remove the flag: `rm var/owner_computer_off` (unless `owner:pair` set it itself and
   released it; it releases only a flag it set). Mac control stays off until you remove it.

## 6. First use (Bobby)

1. **First call:** tap the orb, say something short, tap again. You should see heard, thinking, then a
   reply and its spoken audio (HTTPS turns, not full duplex: no barge-in; D-139). Typing works too.
2. **A tier-2 approval end to end:** ask the assistant for an act in tier 2 (for example, to record a
   payment in a test database). The phone shows a "Waiting on you" card and a sheet with the plain
   summary, the tier, the exact action name and payload (`what_runs`, invisible characters written
   as `\u{...}`), and the expiry. Check it matches what you asked. Approve with Face ID. The phone
   signs with its Secure Enclave key; the server verifies once and runs the act. Also try Decline
   (no signature needed). A wrong or expired one must be refused.
3. **Stop from the phone:** tap Stop. Open requests are voided and the assistant stops (`stopped`
   event). **Coming (plan Task 10):** Stop and Resume from the phone are not built yet; `/phone/resume`
   answers 501 `not_built` until then. Until Task 10, stop at the Mac (`touch var/owner_computer_off`).

Record what happened, and what failed, in the day's session log. Only then can `docs/limitations.md`
say "working on a real phone", with the command that proved it.

## 7. Lost or replaced phone (Bobby)

1. Mac control off: `touch var/owner_computer_off`.
2. Run `pnpm owner:unpair` in your own terminal (same checks as pairing, including the **coming**
   `sudo -v`). The old phone's secret stops working at once, and its stream closes within five seconds.
3. Until a new phone is paired, any act that needs the phone is approved **at the Mac**, never by a
   spoken yes (D-147): removing a phone is never a downgrade. Then pair the new one (section 5).

## 8. What the tiers mean (D-142, D-146, D-147)

| Tier | How it is approved | Examples |
|---|---|---|
| 0 | automatic | reading, looking up |
| 1 | a spoken yes | routine, reversible acts |
| 2 | Face ID signature from the paired phone | spending or recording money, sending to a customer, bulk delete, credentials, turning Mac control on, typing text into a private or secure field or a terminal, any act the judge cannot classify (unknown) |
| 3 | at the Mac only | never satisfied by the agent's own Mac control |

- **Before any phone has ever been paired:** a spoken yes approves tier-2 acts for the exact act, as
  you asked on 2026-11-24. Nothing changes until you pair.
- **After the first pairing:** tier 2 needs the phone. With no active phone it is done at the Mac. The
  spoken-yes fallback never returns (D-147).
- The agent's own Mac control never operates the approval surfaces: the inspection page's approve and
  decline controls, the `owner:pair` terminal, the phone tables (D-146).
- Open choice for you (D-149): before the first phone is paired, a spoken yes on terminal typing can
  give the agent your shell. Option A (default): keep it and pair early. Option B: make terminal typing
  Mac-only until a phone is paired. Tell the team which.

## What is not proven (invariant 9)

Everything: real Apple signing, TestFlight install, Tailscale routing, the Host rule on the real name,
Face ID and Secure Enclave signing on hardware, the QR scan, audio over the tailnet. Simulation tests
cover the server contract, the signed-bytes vector and the iOS logic only. The "coming" items above
(the `sudo -v` presence check, the fingerprint compare, Stop and Resume from the phone) are not built.
