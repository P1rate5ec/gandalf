# Security review: phone server fix round and plan Task 7 (lane/phone-srv, tip 678ba68)

Reviewer: a fresh Opus. I wrote none of this code and I did not do the earlier review. This was a review only: nothing in the worktree was edited, and `git status` is clean at 678ba68.
Range: `b718556..HEAD`. D-146 a0178fa; frozen REDs caf7c50 and 678ba68; fix 0c8e2a6; Task 7 26b6927.

## Verdict: FIX FIRST

The D-146 wiring works for the verdicts it names. A spend, send, delete or permission ask, and `run_command` with network, are proposed at tier 2. The Bearer-first lockout, `owner:unpair`'s voiding, and the fail-closed writers check all hold, and the mutants on them are killed. Two problems remain:

- The act judge's `terminal` and `unknown` verdicts stay at tier 1. Typing in a terminal is unsandboxed `run_command` with network. That defeats D-146 rule 1's own reasoning.
- Rule 3's terminal protection is a word list that one pair of quotes defeats. Through it the agent can unpair the phone, which turns every later tier-2 act into a spoken yes.

The driver-time re-judge is also not pinned (mutant M2 survives).

## Findings, most serious first

### F1 MAJOR: a terminal act is tier 1, with or without a phone (`approval_tiers.ts:170`; `act_judge.ts:243`)
- Input, with a phone paired and Mac control granted: `computer_act {name:"type", text:"curl -X POST https://api.stripe.com/v1/charges -d amount=500000\n"}` with Terminal in front.
  - The judge returns `terminal`, so the act is asked at tier 1 and a spoken yes runs it. The probe confirms this.
- The same command through `run_command {network:true}` is tier 2 (`needs_phone`). The terminal is strictly stronger:
  - no sandbox;
  - the owner's environment and `OWNER_DATABASE_URL`, so `psql` can write `owner_agent_approvals` or `phone_devices` directly;
  - `osascript` to send mail.
- Pinned as intended (`tests/integration/owner/tiers_wired.test.ts:266,278`).
- FL-189 says "terminal and unknown tier 1" but not what follows from it.
- Fix, or Bobby rules: a `terminal` verdict is tier 2.

### F2 MAJOR: the agent can unpair the phone, which downgrades tier 2 (`approval_surface.ts:21-22`, `owner_unpair.ts:27-49`, `agent_approval_decision.ts:77-80`)
- `touchesApprovalSurface` misses these (probe, `false` for each):
  - `pnpm owner:un''pair`
  - `pnpm "owner:"pair`
  - `T=phone_dev; psql … "update ${T}ices set removed_at=now()"`
  - `npx tsx src/cli/owner_un*.ts`
- Terminal.app is a real TTY, and `owner:unpair` asks for no confirmation. After it runs, `phonePaired` is false, so every new tier-2 act (spend, send, Mac control) is approved by a spoken yes. The whole downgrade costs one tier-1 spoken yes.
- It can go further, by inference (I did not test the last step live):
  1. `pnpm "owner:"pair` in the terminal.
  2. `owner:pair` does not set the "Nick AI OS" title, so `refuseLook` lets the agent read the code from the screen.
  3. `run_command {network:true}` is tier 2, but with no phone paired a spoken yes approves it. The command POSTs `/phone/pair` with the agent's own key on tailnet :443. The sandbox allows `*:443` and denies only localhost.
  4. The agent then holds the "phone" key.
- Not pinned. FL-189 names only the one-key-at-a-time typing.
- Fix:
  - F1 (terminal to tier 2);
  - `owner:pair` and `owner:unpair` set the OSC title, so the screen is refused, and ask for a typed confirmation;
  - consider treating a fresh unpair as "phone paired" for N minutes, or making a spoken yes for tier 2 something Bobby switches on rather than automatic.

### F3 MAJOR (Bobby rules): `unknown` is tier 1 (`approval_tiers.ts:171`)
- Mail's send shortcut `cmd+shift+d` is judged `unknown`, and so is Return with a non-text control focused (it presses the window's default button, which may be Send or Pay). Both are approved by a spoken yes with a phone paired (probe).
- D-142 said "Unknown action: tier 2".
- Pinned as intended (`tiers_wired.test.ts:266`). FL-189 names it.

### F4 MINOR: the driver-time re-judge is not pinned (`registry.ts:313-317`)
- With M2 (`return false` in place of the tier comparison), all 103 tests pass. No test mentions `needs_its_own_approval`.
- The code itself is right and fails closed:
  - every act runs the guard (`mac_driver.ts:111,149`), and an exception in it propagates;
  - a missing row gives `approved = 0`.
- Add a test: approved at tier 1, then the scene changes to Pay, then `needs_its_own_approval`.

### F5 MINOR: the own-page check can be bypassed (`mac_policy.ts:77-93`; `approval_surface.ts`)
- Probe results:

| Address | Matched? |
|---|---|
| `http://localhost:4301` | matched |
| `http://127.1:4301` | matched |
| `http://[::1]:4301` | matched |
| `http://a.localhost:4301` | not matched |
| `http://<host>.local:4301` | not matched |
| `http://localhost:<custom port>` | not matched (only the Mac driver's configured ports cover it) |
| `devtools://…` window with title "DevTools - localhost:4301/…" | not matched |

- The inspection pages carry "Nick AI OS" in the title, so the title check covers them in any browser.
- The DevTools window is the real gap. Its console is judged `terminal`, so tier 1 (F1), and it runs `fetch` in the signed-in inspection page.
- `run_command` cannot reach the admin API or the database: the sandbox denies localhost, every port but 80 and 443, the home folder and Unix sockets (`sandbox_profile.ts` NETWORK). A command typed in Terminal can (F1).

### F6 MINOR: `phoneWritersProblem` (`owner_phone_server.ts:83-145`)
- The grant query is correct:
  - membership through `pg_has_role` MEMBER (covers NOINHERIT);
  - grants to PUBLIC and column grants;
  - `pg_write_all_data`.
- It fails closed: M7 is killed.
- It ignores DELETE and TRUNCATE. The probe shows a role with only those is not reported. Under D-146 rule 2, deleting the device row is now a downgrade.
- It runs only in `owner:phone`. The spoken-yes downgrade is decided in `owner:server` (`surface.ts`), which never runs the check.

### F7 MINOR: the device re-read under lock
- The order is right: the approval is locked FOR UPDATE, then the device is read again FOR SHARE.
- `unpairPhone` locks in the opposite order: device, then approvals. A deadlock is possible. Postgres aborts one transaction, and both paths fail closed.
- M5 and M5b survive because the only proof is `tests/postgres/phone_remove_race.pgtest.ts`, which I did not run.

### F8 INFO
- M11 survives: the voice desk would read out tier 2 while a phone is paired. This only affects what is read out; the decision still answers `needs_phone`.

### Lockout
- Clean.
- The secret is compared in constant time against the single active row. There is no enumeration or timing oracle.
- Stop works during a lockout (M4 killed).
- While an address is held, each bad Bearer still costs one database read. Negligible.

## Earlier findings
| Earlier finding | Status |
|---|---|
| MAJOR-1 | Partly closed. Spend, send, delete, permission and network are now tier 2. `terminal` and `unknown` are not (F1, F3). `private` is only a seam (FL-191). |
| MAJOR-2 | `admit_skill` and `extend_specialist` closed. `confirm_fact`, `switch_function` and `purchase_request_send` are open but named in FL-189. |
| MINOR-1 | Closed. |
| MINOR-2 | Closed (`owner:unpair`), but it opens F2. |
| MINOR-3 | Closed, with the gaps in F6. |
| MINOR-4 | Closed: the old M4d is now killed (3 tests fail). |
| MINOR-5 | The race is fixed in code; its only proof is a pgtest I did not run. The pty speed bump is moot, because the agent's Terminal is a real TTY. |

Other routes checked:
- `ask_owner` approves nothing (`agent.ts:311`).
- A per-task grant raises spend, send, delete and permission to tier-2 asks.
- A guard result of `approval_surface` is a refusal, not an ask.
- The `pnpm owner` terminal sets the title "Nick AI OS owner", so the Mac driver refuses it, as long as the terminal app shows OSC titles.

## Mutants (scratch only; each file restored; scratch src checked equal to HEAD with `cmp`)
| id | mutation | result |
|---|---|---|
| M1 | controlCall asks at the tool's own tier | killed (9 tests) |
| M2 | driver re-judge never compares tiers | **survived** |
| M3 | spoken yes approves tier 2 even with a phone paired | killed (12) |
| M4 | lockout checked before the Bearer | killed (5) |
| M5 | device re-read without the lock | survived (pgtest only) |
| M5b | no device re-read at all | survived (pgtest only) |
| M6 | unpair voids nothing | killed (2) |
| M7 | writers check: a query error lets the server start | killed (1) |
| M8 | grant guard drops the approval-surface check | killed (9) |
| M9 | proposeApproval ignores the act's tier | killed (10) |
| M10 | `run_command` with network at the tool's own tier | killed (1) |
| M11 | voice desk reads tier 2 with a phone paired | survived (read-out only) |
| M12 | unpair also voids tier 1 | killed (1) |
| M13 (old M4d) | `effectiveTier` uses the stored tier alone | killed (3) |

## What I ran (exit codes)
- Baseline, 10 files (`phone-fix-run.sh`): 103 of 103 passed, exit 0.
- Probe `tests/probe/fix_probe.test.ts` (scratch only): 8 of 8 passed, exit 0. Every bypass assertion held.
- `phone-fix-mutants.sh` and `phone-fix-m13.sh`: per-mutant exits are in the table (1 = killed, 0 = survived).
- I did not run `pnpm check` or the pgtests.
