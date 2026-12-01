# Security review: owner phone server (plan Tasks 3-6), lane/phone-srv

Reviewer: fresh Opus. I wrote none of this code. Review only; nothing in the worktree was edited.
Range: `a510967..HEAD` (b718556). Frozen REDs ff7f1c0; implementation b0fc17b, 0e5e515, 21ad8f7, 0801746, b718556.

## Verdict: FIX FIRST

The cryptography, pairing, auth plumbing and verify-once logic are sound, and the frozen tests pin them well:
12 of 14 mutants were killed, and the one other survivor is an equivalent mutant. The problem is the
tier-2 floor ("money, sending to a customer, delete, Mac control, private text needs the phone"). It is
enforced only by tool name, so the generic computer and shell tools get around it with a spoken yes.
That is a design gap in R1, not a coding bug, and Bobby has to rule on it before the claim "money and
sends need Face ID" is made anywhere. Every other finding is minor.

## Findings

### MAJOR-1: the tier-2 floor can be bypassed through tier-1 generic tools
`src/domain/owner_agent/approval_tiers.ts:111-113` puts `run_command`, `browser_open` and `computer_act`
at tier 1.
- When a grant is live, `src/tools/owner/registry.ts:325` turns any act the judge does not find routine
  into `ask_<class>`. The classes include `spend`, `send`, `delete` and `permission`
  (`src/domain/computer_use/act_judge.ts`). That ask becomes a per-act `computer_act` approval at
  tier 1, so a spoken yes approves it.
- Concrete input, with the Mac driver on: `computer_act {name:"click"}` on a checkout "Pay" button, a
  Mail "Send" to a customer, or the inspection page's "Approve" button on an open tier-2 row. The judge
  rates these `spend`, `send` and `permission`. A spoken yes approves the click. The tier-2 act runs
  without any phone signature: the inspection page counts as "at the Mac", so its own approve path
  accepts the click.
- `typing private-field text` (D-134 gap 2) is listed only as the alias `type_private_text`, which no
  tool uses. The real way to type text is `computer_act` type, which is tier 1. That floor item is
  therefore not enforced at all.
- `run_command` is asked for only when `network:true`. It then runs an arbitrary command with internet
  access (exfiltration is a send; it can also call paid APIs).
- Not pinned. `approval_tiers.test.ts` checks names only.
- Recommendation: derive the tier from the act, not the tool name. A `computer_act` or `browser_open` ask
  whose judge verdict is `spend`, `send`, `delete` or `permission`, or any `type` act on the `mac` driver,
  goes to tier 2. `run_command` with network goes to tier 2. One option is to give the approval row a
  derived kind such as `computer_act:spend` so the table can see it.

### MAJOR-2: R1 consequences, item by item
- `admit_skill` (effects `permission`): permanently admits third-party bytes into the agent's tool
  surface. This is a permission change. Recommend tier 2, or tier 3 alongside `change_tiers`.
- `extend_specialist` (effects `permission`): grants tools to a specialist, though each tool's own gate
  still applies. Recommend tier 2 to match the human gate on "changes permissions"; tier 1 is defensible.
- `confirm_fact` writes `config/business/`. If a fact path can hold a price or deposit, that is a price
  change made by voice. Check `factKeys`; if it can, move to tier 2.
- `switch_function` (turns on one of 30 follow-up functions) and `purchase_request_send` are acceptable
  at tier 1 only if every send really waits for `outgoing_release` (tier 2). Not verified here.
- FL-189 names only the first three items. It should name `computer_act`, `browser_open` and the
  private-text gap.

### MINOR-1: 429 lockout also blocks the real phone's Stop (proved by a probe)
`src/owner/phone/app.ts:191` checks the failure count before the Bearer. Behind `tailscale serve`, every
caller's address is 127.0.0.1. Five bad requests a minute from any tailnet peer, or from any local
process, keep the paired phone at 429, including `/phone/stop`.
- Probe `tests/probe/lockout_probe.test.ts` (scratch only): five 401s, then a valid Bearer on
  `POST /phone/stop` gets 429 and `surface.stop` is never called. Exit 0, meaning the assertion of 429
  held.
- FL-185 is honest about lockout but does not mention Stop.
- Fix: check a well-formed Bearer before the limit, and count only failures. A 256-bit secret needs no
  throttle on success.

### MINOR-2: there is no way to remove a phone
`removeDevice` (`src/services/owner/phone_devices.ts:200`) has no caller. A lost phone can only be revoked
with SQL as the owner. Contract and plan both say "removed at the Mac". There is no FL row. Add
`pnpm owner:unpair` (TTY only) or an FL row.

### MINOR-3: grant window after migration 0020
Until `pnpm db:grant-runtime` is re-run, the default privileges give `nick_runtime` and `nick_office`
INSERT and UPDATE on `phone_devices`. With that, a public-world SQL compromise could insert or swap a
device key and sign tier-2 approvals. This pattern already exists for every new table
(`docs/database_roles.md:207`), but this table makes it worse. Suggestion: `owner:phone` refuses to
start while either role holds INSERT or UPDATE on `phone_devices`.

### MINOR-4: nothing pins FL-188 (mutant M4d survived)
If `effectiveTier` trusted the stored tier alone, every test would still pass. The code is right; the
claim that a row from before 0020 (tier 1 by default) for a floor action cannot be approved by voice is
just not tested. Add a test.

### MINOR-5 (informational)
- In `decidePhoneApproval`, the device is read without a lock
  (`agent_approval_decision.ts:128`), so there is a millisecond race against `removeDevice`.
- The `owner:pair` TTY check stops pipes but not a pseudo-terminal (`script`). It is a speed bump, not
  proof that a person is there.
- The server cannot attest that the key is a Secure Enclave key or gated by Face ID; it only knows it is
  the key registered at pairing.
- The action name is not in the signed bytes. It is bound only through `approval_id` and the row
  (`isIntact` covers `payload_hash`), which is fine while the server is trusted.

## Checked and clean
- Pairing:
  - `randomBytes(16)` code, `randomBytes(32)` secret, SHA-256 only at rest; the raw code and secret are
    absent from the database (tested).
  - 600 s by the server clock.
  - Single use: `SELECT … FOR UPDATE` on the code row, then a re-read under READ COMMITTED gives `used`.
  - Two pairings at once: the unique index `phone_devices_one_active` turns the clash into
    `already_paired`.
  - A wrong code returns before the row is touched.
  - `bad_key`: strict base64, 65 bytes, `0x04`, on the curve (OpenSSL import), `key_id` bound to the
    point.
  - The audit trail holds only `expires_at` and `key_id`.
- Auth: exact Host check (421); `timingSafeEqual` on 32-byte hashes; only active devices; every route
  except healthz and pair needs the Bearer, including unknown routes; `logger:false`; body limit 16 KiB,
  and 4 MiB only on `/phone/hear`; `isWholeWav` rejects truncated or padded uploads before transcription;
  the SSE stream re-checks the device every 5 s.
- Signatures:
  - Signed bytes are exactly D-143 + R7 and match the vector.
  - The request is rebuilt from the row, with `device_id` from the Bearer.
  - DER is verified through `node:crypto`; OpenSSL rejects non-canonical DER.
  - Verify-once: the approval row is locked `FOR UPDATE`, so a race or replay gives `already_decided`.
  - Expiry uses the server clock only.
  - A spoken yes gets `needs_phone` or `at_the_mac`; the phone on tier 3 gets `at_the_mac`; a removed
    device gets `no_device`; a stopped run gets `run_not_live`.
  - `claimApproved` re-runs `isIntact` at execution.
  - The 120 s lifetime can only shorten.
- No other path: tier 2/3 can only be decided by voice (gated), `inspection_ui`/`owner_terminal` (at the
  Mac, by design) or the phone (signed). `PHONE_VIA` is refused in `decideOwnerApproval`. No tool imports
  the decision module. The inspection page posts only on a button click.
- Roles: `phone_*` and `owner_agent_*` are read-only for the office role, and all owner-only tables are
  read-only for the public role.
- Boundaries: nothing public imports phone code. The `node:crypto` exception is one file and one built-in.
- Drift: `drizzle-kit generate` in scratch reported "No schema changes".

## Mutants (scratch copy; each restored; final diff of scratch src against worktree is empty)
| id | mutation | result |
|---|---|---|
| M1 | phone path: drop early `state !== open` | survived (equivalent: `answerApproval` refuses) |
| M1b | M1 plus `answerApproval` sees `open` | killed (2 failed) |
| M2 | `approval_id` and `nonce` left out of the rebuilt request | killed (5) |
| M2b | `verify` always true | killed (9) |
| M3 | phone decision clock frozen at `createdAt` | killed (1, rerun clean) |
| M3b | tier 2 lives 72 h | killed (2) |
| M4 | voice tier gate removed | killed (1) |
| M4b | phone may approve tier 3 | killed (1, rerun clean) |
| M4c | unknown kind is tier 1 | killed (1) |
| M4d | `effectiveTier` = stored only | **survived** (MINOR-4) |
| M5 | `activeDevice` ignores `removed_at` | killed (1) |
| M5b | `key_id` binding dropped | killed (1, rerun clean) |
| M6 | claim skips `isIntact` | killed (1) |
| M7 / M7b | pairing code reusable / never expires | killed / killed |

## What I ran
- Worktree, the 9 phone test files (approval_signature, approval_tiers, phone_pairing, owner_phone_app,
  approvals_signed, phone_devices, phone_contract, import_boundaries_phone, runtime_role): 97 of 97
  passed. Vitest exit 0; the recorded `EXIT=0` was the pipe's, but the summary showed no failures.
- `npx drizzle-kit generate` in scratch: exit 0, no changes.
- `bash phone-srv-mutants.sh`, then `phone-srv-mutants2.sh`. Exit codes per mutant are in the table:
  1 means killed, 0 means survived.
- Lockout probe: exit 0. Its assertion that Stop gets 429 held.
