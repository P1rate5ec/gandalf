# Security review: phone server fix round 2 and D-148 (lane/phone-srv, tip 2af00fff)

Reviewer: a fresh Opus. I wrote none of this code and did neither earlier review. Review only: the worktree was not edited and `git status` is clean at 2af00fff.
Range: `678ba68..HEAD`. D-147 b5f393f; REDs 5a6a207; fix c509f547; docs a448e100; D-148 f0bd6547; REDs 8952cd12; fix 2af00fff.

## Verdict: FIX FIRST

What D-147 and D-148 set out to do is done, and the new checks are well pinned (14 of 15 mutants killed):
- terminal and unknown acts are tier 2;
- the ever-paired rule holds;
- the writer check covers DELETE and TRUNCATE;
- the lock order is the same everywhere;
- pairing needs the flag and no live task.

Two problems remain:
- **F1.** A terminal can still be reached with clicks the judge rates `routine`. Once a phone is paired, that gives an unsandboxed shell with no Face ID, and from there `phone_devices` can be emptied or its key swapped.
- **F2.** FL-211 says it is "closed" by D-148. It is not. D-148 only stops the agent reading the pairing code off the screen.

## Findings, most serious first

### F1 MAJOR: Finder's "Open With > Terminal" runs an unsandboxed shell from routine clicks (not pinned)
Where:
- `src/domain/computer_use/act_judge.ts:259-263`: a click is rated `terminal` only when the front app is a console.
- `src/adapters/computer/mac_driver.ts:317-331`: `open_file` refuses executables, but Finder never goes through it.
- `src/adapters/computer/sandbox_profile.ts:70`: the sandbox may write into the workspace, including the execute bit.

Input, with a phone paired:
1. `run_command` without network, which is never asked: `printf '#!/bin/sh\n…\n' > runme; chmod +x runme` in `var/owner_workspace`.
2. `open_file` on the workspace folder (a folder is `routine`).
3. In Finder: click the file's row, click File, hover over "Open With", click "Terminal".

Every act is judged `routine` (probe P1, 5 of 5). `tierForAsk("computer_act","routine")` is 1, so under a grant nothing is asked at all, and without one a spoken yes is enough. The sandbox probe made `runme` with mode rwx and no quarantine attribute (only `com.apple.provenance`).

Terminal runs the file as Bobby's user. **By inference: I did not run this last step live on the Mac.** That shell can do any of these:
- `DELETE FROM phone_devices`. `phoneEverPaired` is then false, and a spoken yes approves tier 2 again (defeats D-147 rule 2).
- Update `pub` to the agent's own key.
- Remove the computer-off flag.

Fix:
- Rate as `unknown` any Finder or Dock click inside "Open With", "Services" or "Quick Actions", and any menu item that names a console or editor app.
- Or refuse Finder windows that show the workspace.

The same route works through "Python Launcher" for a `.py` file.

### F2 MAJOR (a claim; Bobby rules): before the first pairing, D-148 does not stop self-pairing (FL-211 says "closed")
- Before any pairing, terminal typing is a spoken yes (D-146 rule 2, kept by D-147).
- One such yes can type a detached command. It waits until no task is live, runs `touch var/owner_computer_off`, then runs `script -q /tmp/o pnpm owner:pair </dev/null`.
  - `script` gives the command a terminal: the probe shows `isTTY true true`.
  - The code goes to a file, not to the screen.
  - The command then POSTs `/phone/pair` with a key it made with openssl, or simply runs `psql … insert into phone_devices`.
- Such a process also outlives Bobby's later pairing and can rewrite his device row.
- FL-211 should say this. To actually close it: no Mac control (or terminal typing at tier 3) until the first phone is paired.

### F3 MINOR: owner:server's writer-check result is pinned only by source text (`src/cli/owner_server.ts:96-100`)
M7 survives: `if (problem === "never")` passes every test.

### F4 MINOR: the hold covers only the instant the code is printed (`src/cli/computer_off_hold.ts:78-85`)
- `owner:pair` exits right after printing.
- For the code's 10-minute life, only Bobby's own flag protects it.
- The title is not set again. A prompt theme that sets the title retitles the window, and then it is not an own page (probe P3).
- Not named: Bobby removing the flag before the code is used.
- Suggestion: wait, holding the flag and title, until the code is redeemed or expires, then clear the screen.

### F5 INFO
- `touchesApprovalSurface` still misses `pnpm "owner:"pair` (P3). This is now moot (flag, task check, tier 2).
- The task check is a check-then-use: a task can start after it. That is harmless, because the flag refuses screen, act and shell (M10 killed).
- A command already running is not stopped by the flag.

## The questions asked
- **Can the agent make the flag itself?** Not from the sandbox: `touch` outside the workspace gives "Operation not permitted", exit 1. Through Terminal it costs a tier-2 act. Through F1 it is possible.
- **Does the flag stop the agent at once?** Yes: every act checks it (`registry.ts:311`, `workspace_tools.ts:144`), and grants end within 2 s.
- **Can `phone_devices` be emptied?**
  - No code path deletes from it, and it has no foreign-key cascade.
  - Other roles are refused (M6 and M6b killed).
  - The owner role can, but only from an unsandboxed shell, which means F1 or F2.
- **Is "terminal" judged reliably?** These are all rated `terminal`:
  - Terminal, iTerm, VS Code and Cursor;
  - Script Editor, Automator and Shortcuts (typing and clicking Run);
  - Hyper and Tabby through their "Terminal input" label.

  An unlabeled field, ⌘R, Return, "Execute Query" and "Run Current" are rated `unknown` or `send`, which is tier 2. `osascript` and `open` are denied inside the sandbox. `open_app` opens only from the fixed Applications folders. The gap is F1.
- **Can a legitimate owner recover (invariant 7)?** Yes:
  - A lost phone: touch the flag, run `owner:unpair`, then approve tier 2 at the Mac until a new phone is paired.
  - A crashed live task blocks pairing until a server adopts it (named in FL-211).
  - A database that cannot answer makes the command refuse.

## Earlier findings
| Finding | Status |
|---|---|
| R1 MAJOR-1 | Closed for terminal and unknown. F1 is the remaining route. `private` is a seam (FL-191). |
| R1 MAJOR-2 | Closed for `admit_skill` and `extend_specialist`. The other three are named in FL-189. |
| R1 MINOR-1, -2, -4 | Closed. |
| R1 MINOR-3 | Closed (DELETE and TRUNCATE; owner:server too). See F3. |
| R1 MINOR-5 | Race fixed. The pty speed bump is moot (`script`): see F2. |
| R2 F1 | Closed (M3 killed). F1 above is a new route. |
| R2 F2 | Closed after pairing (M1 and M2 killed). Before pairing: F2. |
| R2 F3 | Closed (M3b killed). |
| R2 F4 | Closed (M14 killed). |
| R2 F5 | Closed, or named in FL-210. |
| R2 F6 | Closed (M6 and M6b killed). F3 remains. |
| R2 F7 | Closed in the recorder (M13 killed). I did not run the pgtest. |
| R2 F8 | Closed (M11 killed). |

## Mutants (scratch only; each restored; every file under `src` checked equal to HEAD with `cmp`)
| id | mutation | result |
|---|---|---|
| M1 | ever-paired line removed from the voice decision | killed (9) |
| M2 | `phoneEverPaired` counts only active rows | killed (10) |
| M3 | terminal at the tool's tier | killed (6) |
| M3b | unknown at the tool's tier | killed (4) |
| M4 | no flag check | killed (6) |
| M5 | task check that throws counts as "none running" | killed (2) |
| M5b | live task ignored | killed (2) |
| M6 | TRUNCATE dropped from the writer check | killed (2) |
| M6b | DELETE dropped from the writer check | killed (3) |
| M7 | owner:server ignores the writer-check result | **survived** |
| M8 | no title | killed (4) |
| M9 | clears the flag it did not set | killed (4) |
| M10 | `run_command` ignores the flag | killed (2) |
| M11 | voice desk uses the active phone only | killed (2) |
| M12 | flag not put back | killed (4) |
| M13 | unpair locks the device first | killed (1) |
| M14 | driver-time re-judge never compares | killed (2) |

## What I ran (exit codes)
- Baseline, 13 changed test files: 154 of 154 passed, exit 0.
- Probe `tests/probe/r2_probe.test.ts` (scratch only): 4 of 4, exit 0. Results are in `phone-r2-probe-out.json`.
- Sandbox probes with `sandbox-exec`: writing the workspace file, exit 0; touching the flag outside the workspace, exit 1.
- `script` TTY probe: exit 0.
- `phone-r2-mutants.sh`, `phone-r2-m13.sh` and `phone-r2-m14.sh`: exit 1 means the mutant was killed, 0 means it survived.
- I did not run `pnpm check`, the pgtests, or anything live on the Mac.
