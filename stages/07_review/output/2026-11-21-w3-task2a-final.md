# Wave 3, task 2a: final check of fix round 2

- Checked: commit `ded4ae9` on `w3/policy` (fix round 2), against `fd8692a` (round 1), only the
  21 files `ded4ae9` touched. `cca611f` (the test author's 3a/3b drafts, later in the lane) was
  not read or run.
- Reviewer: wrote none of the code, and did not do the first review or the re-check.
- Copies, each made with `mktemp -d` under the session scratchpad, from `git archive`:
  - `t2a-final-bnd-e0zImk24`: `ded4ae9`, with a real copy of `node_modules` (`cp -Rc`), so the
    boundary checker reads true. All gates, plants and mutations ran here.
  - `t2a-final-SEF760LK`: `ded4ae9`, with `node_modules` symlinked. Used for child-process runs.
  - `t2a-final-fd86-FAQWBX7G`: `fd8692a`, with `node_modules` symlinked. Used to compare
    commands before and after the round.
- The lane was not modified and nothing ran inside it. Only read-only git was used. No `.env*`
  file was opened. No login was created or read. No process was signalled.
- Probes, plants and mutations are in `t2a-final-probes/` (`cases.ts` and the two `*_probe`
  files under `hold/probe_final_bnd/`, `cmd_probe.test.ts`, `plant.py`, `mutate.py`, and their
  `*.jsonl` outputs).
- Date: 2026-11-21. Layer of every claim: **tested in simulation, on one Mac.**

## Verdict: 2a CLOSED, with four limits registered (L-2A-1 to L-2A-4 below)

Every item ruled into round 2 holds, with my own evidence:

- **T2A-11:** an unknown key is named only when it is a lower-case word, and topic ids are
  always `(key)`.
- **T2A-12:** no file under `src/` can reach the entry file. Every way of importing it that I
  planted was refused.
- **T2A-15:** five commands read the configuration before they open the database.
- **T2A-13 and T2A-14:** the items carried to task 3a are written into its first step.

One new finding is Medium, **T2A-16**: the YAML library writes file text to stderr as a Node
warning, next to the one line. It was there before task 2a, it is not caused by this round, and
an attacker cannot reach it: the file is written by the operator, on this machine. So it is a
registered limit, with a one-line fix for the next task that touches the loader. It is not a
blocker. If the coordinator rules that it contradicts the runbook's "one line on stderr" claim
badly enough to stop the task, that is the only finding that could.

## Status of every finding

| Finding | Status | Evidence (mine unless stated) |
|---|---|---|
| T2A-1 the wiring test can be fooled | **Closed** | Round 1's three ways were closed in the re-check. The fourth way (T2A-12) is closed now. The task's tests pass at `ded4ae9`. |
| T2A-2 the entrypoint's refusal path unpinned | **Closed** | The real-entrypoint tests pass at `ded4ae9`. I did not re-run the re-check's mutations R11, R15 and R16'. |
| T2A-3 refusal after the lock and the migration | **Closed** | My brain probe: 20 bad files, `atExit` always `{lock:false, spool:false, data:false}`, `exit(1)`, stdout empty. |
| T2A-4 nothing limits a note's `from` and `to` | **Closed** | Status from the re-check. Its tests pass at `ded4ae9`. The hostile list in `w3_config_coercion_rows` is now built by concatenation; the strings are the same. |
| T2A-5 six unpinned properties | **Four closed. Two (R7, R8) carried to 3a, now written down** | See T2A-14. |
| T2A-6 the words | **Closed** | Not touched by round 2. |
| T2A-7 rows repeated at every start | **Carried to task 3a, written down** | Plan, Task 3a step 1, the block "Carried from task 2a's reviews". |
| T2A-8 a bad configuration gives no path or key | **Closed for the line. See T2A-16 for stderr beyond the line** | The probe tables below. |
| T2A-9 natural exit vs forced exit | **Information; no change** | No change asked. |
| T2A-10 information | **Information** | The `docs/limitations.md` row stays with task 9, as the plan says. |
| T2A-11 unknown plain keys printed as typed | **Closed, with residue (L-2A-1)** | Section 1. |
| T2A-12 the rule walked around through the entry | **Closed for `src/`. Scope limit L-2A-2** | Section 2. |
| T2A-13 a missing `from` keyword fails silently | **Carried to task 3a, written down** | Section 4. |
| T2A-14 deferred items not recorded | **Closed** | Section 4. |
| T2A-15 four commands migrate before reading a bad configuration | **Closed (`pnpm admin` by reading only)** | Section 3. |
| **T2A-16 (new, Medium, pre-existing)** YAML warnings print file text on stderr | **Registered limit L-2A-3** | Section 1, under T2A-16. |
| **T2A-17 (new, Low)** the two-world rule for the brain app covers `src/` only | **Registered limit L-2A-2** | Section 2. |
| **T2A-18 (new, Low)** test gaps that survived mutation | **Registered limit L-2A-4** | Section 5. |

## 1. T2A-11: hostile keys through the real brain and chat entrypoints

How I ran it: the harness of `tests/integration/cli/w3_brain_start.test.ts` and
`w3_chat_start.test.ts`, copied unchanged into my own files. The brain ran through its real top
level, in-process, with the real loader and a stub app. The chat ran through the real
`runChatCli`. I wrote 20 hostile files and one good control, and checked stdout and stderr on
every run against:

- each key's own text;
- a sentinel placed in keys and values;
- `/Users`, `/private` and `/var/folders`;
- the error's internal message (`Invalid business config`, `unknown key(s)`, `must be`);
- an escape character;
- a stack frame.

**Brain and chat give the same result in every case.** Each run gave:

- exactly one line on stderr, and nothing on stdout (the brain's JSON log stream included);
- exit 1;
- for the brain, no spool directory, no lock and no database; for the chat, no database
  directory;
- no leak from the list above.

| Case | Printed after `brain: ` / `chat: ` `...Correct these settings in it:` |
|---|---|
| digits only (`4165550199`): at the root / under `scheduling` / inside `scheduling.weekly[0]` | `(key)` / `scheduling.(key)` / `scheduling.weekly.0.(key)` |
| an access-key-shaped capital string (built by concatenation): at the root and under `pricing.tax` | `(key), pricing.tax.(key)` |
| `jane-doe-<sentinel>` | `(key)` |
| `sk_live_<sentinel>4eC39Hq` (built by concatenation) | `(key)` |
| a key holding a line break and a forged `brain:` line | `(key)` |
| a 10,000-character key, as an explicit `? key` (top level and nested) | `(key)` / `scheduling.(key)` |
| a 10,000-character implicit key | the not-YAML line `(line 1)`: the parser's 1024-character limit on implicit keys |
| a topic id of digits with an empty answer | `topics.(key)` |
| lower-case topic ids, a bad answer, an unknown key inside a topic | `topics.(key).(key), topics.(key).answer, topics.(key).bogus_key` |
| known paths, with values holding a sentinel and currency codes | `business.name, handoff.transfer_target_e164, hours.weekly.0.close, limits.low_confidence_threshold, pricing.tax.rate_bps` |
| `constructor`, `__proto__`, `toString`, `hasOwnProperty` | `(key), constructor` |
| `jöhn`, an escape plus sentinel, `a b` | `(key)` |
| a hostile key inside `pricing.fees[0]` | `pricing.fees.0.(key)` |
| 14 hostile keys | one `(key)` (repeats are merged) |
| a sentinel inside a YAML syntax error | the not-YAML line `(line 3)` |
| **`jane_doe`** | **`jane_doe`** |
| **`sk_live_qwertyuiopasdfgh`** (lower case only, built by concatenation) | **`sk_live_qwertyuiopasdfgh`** |
| **40 lower-case letters** / 41 | **printed as typed** / `(key)` |

**What can still be printed as typed** (`config_error.ts`, `UNKNOWN_KEY_NAME`):

- an unknown key of 1 to 40 characters, all lower-case ASCII letters and `_`, starting with a
  letter. Examples: a lower-case name such as `jane_doe`, a passphrase such as
  `correct_horse_battery_staple`, or a key-like string with no digit and no capital.
- keys the schema itself has, and list indexes. These are not somebody's text.

Nothing else is printed as typed: no digit, no capital, no hyphen, no non-ASCII character, and
nothing longer than 40.

**Is the residue acceptable? Yes, as a registered limit.**

- Phone numbers, e-mail addresses and real provider keys all hold a digit, a capital, `@` or
  `.`, so they cannot pass.
- What is left is a lower-case word. Naming it is how a mistyped setting (`scheduling.enabld`)
  is found.
- The runbook (step 9) states the residue exactly. The limit's wording is L-2A-1.

**Checked by reading:** the error's own `message` still holds the raw keys and zod's messages,
and `cause` holds the absolute path when the file cannot be read. Every place in `src/` that
handles a `ConfigError` prints only `describeConfigError`: `runCli` and the chat. No logger is
given the error. Information only.

### T2A-16 (new, Medium, there before task 2a): the YAML library writes file text to stderr

How I ran it: `pnpm -s seed` as a real child process, in my copy, with a clean environment and
a temporary database directory. I wrote `config/business/business.yaml` (the copy's own file)
and restored it afterwards.

| File | stderr |
|---|---|
| `name: !SENTINELTAGQ9 SENTINELVALQ9` plus an unknown key | the one line, then `(node:PID) [TAG_RESOLVE_FAILED] YAMLWarning: Unresolved tag: !SENTINELTAGQ9 at line 2, column 9:` and **the whole source line `name: !SENTINELTAGQ9 SENTINELVALQ9`** with a caret |
| `name: !Hunter2SENTQ9pass` (a pasted password-like value starting with `!`) | the one line (`business.name`), then the warning, which **quotes the value** |
| `? [jane, SENTQ9COLL]` as a key | the one line `(key)`, then `Warning: Keys with collection values will be stringified ...: "[ jane, SENTQ9COLL ]"` |
| a collection key under `topics` | the one line `topics.(key)`, then the same warning, which **quotes the key** |

In every case: exit 1, and no database directory was made (so T2A-15 holds).

Why it happens: `loadBusinessConfig` calls `parseYaml(text)` with no options
(`business.ts:336`; the same call is at `be0ddc0:324`). `yaml@2.9.1` sends every document
warning to `process.emitWarning`, and Node prints that on stderr. Any unquoted value that starts
with `!` is read as a tag, so this is not an exotic input.

Not seen by the in-process tests: their spied `process.stderr.write` does not receive Node's
warning output. Only a real process shows it.

What it contradicts: the runbook's "print one line on stderr" and "The line never holds a value
from the file". The line itself is clean; stderr is not. On a successful start the same warning
would also reach the brain's service journal. I did not reproduce a valid file that warns.

Why it is a limit and not a blocker:

- It is older than task 2a.
- The file is the operator's own, on this machine; there is no remote path to it.
- The fix is one line plus one child-process test.

Fix for the next task that touches the loader (task 3a touches the configuration):
`parseYaml(text, { logLevel: "error" })` (or `parseDocument` with its warnings dropped), and a
child-process test showing that a `!tag` value and a collection key leave exactly one stderr
line. Wording: L-2A-3.

## 2. T2A-12: planted violations

Each plant was applied alone in the copy with real dependencies, then removed. I ran
`pnpm boundaries` and `tests/security/w3_brain_entry_imports.test.ts` on each.

| # | Plant | `pnpm boundaries` | Entry-import test |
|---|---|---|---|
| P01 | alias `callApp = buildBrainApp` in the entry; a second command imports it | **refused** (`brain-app-only-from-brain-cli`) | fails (export pin) |
| P02 | barrel `src/cli/index.ts` with `export *` from the entry; the second command imports the barrel | **refused** | fails |
| P03 | dynamic `import("./brain_server.js")` | **refused** | fails |
| P04 | `createRequire` and `require("./brain_server.js")` | **refused** (+ `non-literal-load`) | fails |
| P05 | type-only import of a type exported by the entry | **refused** | passes (a type is not a runtime export) |
| P06 | `../cli/../cli/./brain_server.js` from `src/services` | **refused** (+ `services-layer`) | fails |
| P07 | `export *` of the app from the entry, no importer | ok | **fails** (export pin) |
| P08 | `export default buildBrainApp`, no importer | ok | **fails** |
| P09 | the builder inside an exported object, no importer | ok | **fails** |
| P10 | the builder hung as a property on an existing export, no importer | ok | passes. Unreachable from `src/`, which cannot import the entry; reachable only from `tests/` or `scripts/` |
| P11 | other letter case `./Brain_Server.js` | **refused** | fails |
| P12 | `.ts` extension | **refused** | fails |
| P13 | package self-reference `nick-ai-os/src/cli/brain_server.js` | **refused** (`package-not-allowed`, `unresolved`) | fails |
| P14 | `export { brainStartupProblem } from "./brain_server.js"` in another file | **refused** | passes |
| P15 | side-effect import of the entry from `src/receptionist` | **refused** | passes |
| P16 | computed dynamic import | **refused** (`non-literal-load`) | fails |
| P17 | a symlink to the entry, imported by a second command | **refused** (+ `src-layout`) | fails |
| P18 | `scripts/second_brain.ts` imports an alias from the entry | **ok** | **fails** (export pin) |
| P19 | **`scripts/second_brain.ts` imports `src/http/brain/app.ts` directly** | **ok** | **passes** |
| P20 | the round-1 shape: the entry re-exports `loadEmergencyLexicon` and `chat.ts` imports it from the entry | **refused** | fails |

Every plant inside `src/` is refused by the checker. Every change to what the entry exports
that could carry the builder is refused by the export pin. P10 carries it only in a way `src/`
cannot reach.

`brain_server.ts` at `ded4ae9` exports only `brainStartupProblem` and `refuseSchedulingNotReady`,
and neither is the builder (pinned by the new test). `loadEmergencyLexicon` moved to
`src/cli/emergency_lexicon.ts`. Its only importers are `chat.ts` and `brain_server.ts`; no test
imported it.

**T2A-17 (new, Low): the rule covers `src/` only (P19).** The checker scans only `src/`
(`scripts/check_import_boundaries.ts`). A file under `scripts/` that builds the brain app is
refused by nothing. The same was true at `fd8692a`, so this is the rule's scope, not a
regression. Today no script builds the app. The other half of the brain app's protection is the
real-entrypoint test, and it covers only `pnpm brain`. Wording: L-2A-2.

**Is a fixture outside the pinned table as binding as an entry in it?**

- **Against code changes: yes.** The alias test asserts that this rule, and only this rule,
  fires, and only on the second command. That is the table's "violates only this rule". The
  near-miss test is the table's near miss. The file is under `tests/**`, so `pnpm check` runs
  it. Mutations M01 (second half removed), M02 (`src/cli` exempted) and M03 (only `src/cli`
  checked) are all killed by it, while `pnpm boundaries` on the real tree still says `ok`.
- **Against deleting or emptying the test file: no.** The table's completeness test (BC-9: the
  fixture keys equal the rule ids) would still pass, because the rule id keeps its first-half
  fixture.
- So it binds a little less firmly than a table entry. That is acceptable: deleting a security
  test file shows in the diff, and the table holds one violation per rule id by design.
- If the table later takes several violations per id, move the alias fixture into it.

## 3. T2A-15: the commands and their earlier refusals

How I ran it: each command's own top level, in-process, the way
`tests/integration/cli/w3_commands_bad_config.test.ts` does. Everything was real except the
configuration path. `openDatabase` and `loadBusinessConfig` were wrapped only to record the
order of calls. The same 15 cases ran at `fd8692a` and at `ded4ae9`.

| Case | `fd8692a` | `ded4ae9` |
|---|---|---|
| seed, NODE_ENV=production, good configuration | open, load, refusal line, exitCode 1, database made | load, open, **the same line, the same code, database made** |
| seed / spool:replay / retention:purge / contact:delete, bad arguments, good configuration | usage, 2, database made | **identical** |
| contact:delete `--confirm` with an unknown id, good configuration | "no such contact.", 1 | **identical** |
| seed, DATABASE_MIGRATE=bogus, good configuration | EnvError line, exit 1, no database | **identical** |
| seed, good configuration, control | inserted, 0 | **identical** |
| seed, NODE_ENV=production, **bad** configuration | the configuration line, exit 1, **database made and migrated** | the configuration line, exit 1, **no database** |
| seed, DATABASE_MIGRATE=bogus, **bad** configuration | EnvError line | **the configuration line** (exit 1, no database either way) |
| spool:replay, retention:purge `--confirm`, contact:delete; bad, missing, not YAML | the line, exit 1, database made | the line, exit 1, **no database, no spool** |

Conclusions:

- **No protective refusal was weakened.** With a good configuration, every refusal fires with
  the same line, the same exit code and the same database state as at `fd8692a`.
- **The side effect named in the brief is smaller than stated.** At `fd8692a` a bad
  configuration was already reported before seed's production refusal, because the
  configuration was loaded while the call to `runSeed` was being built. The only new ordering is
  a bad configuration reported before `openDatabase`'s environment refusals (for example
  `DATABASE_MIGRATE`). Both orders exit 1 with nothing written.
- Observed, older than task 2a, outside it: seed's production refusal comes after the database
  is opened and migrated, at both commits.

**`pnpm admin`** was read, not run, because it needs the login only Bobby creates. The order is:
`loadEnv`, then the login check (it refuses and returns), then a log line `admin_login_loaded`
on stdout, then `loadBusinessConfig`, then `openDatabase`, all inside `runCli`. The source test
pins "load before open, once" (M21 and M23 killed). It does not pin "after the login check"
(M22 survives; see T2A-18).

## 4. T2A-13 and T2A-14: the plan

`docs/superpowers/plans/2026-11-15-k1-w3-policy.md`, Task 3a (line 785), step 1 (line 871),
holds a dated block at lines 928 to 950: "Carried from task 2a's reviews (added 2026-11-21 ...)".
It sits before step 2, where the RED commit is made. It covers:

- **T2A-7:** a row only when `from` or `to` changed. Three named tests: a second start writes
  no row; a changed file writes one; the warning is still given at every start.
- **Carried pin 1 (R7):** `self_service_value_coerced.yaml`'s
  `audit_includes: [config_value_coerced]`, shown red when the simulator's audit call is
  removed.
- **Carried pin 2 (R8):** the chat on an empty database with a coercing configuration, red when
  `prepareServices` runs before `migrate`.
- **T2A-13:** a walk of every coercible enum member, with the exact row asserted. A member
  missing from `COERCION_KEYWORDS` is refused, not recorded as `unreadable`.

Both review files it cites are committed in the lane at `ded4ae9`. Covered as asked.

## 5. Gates, regression and mutations

| Check (copy with real dependencies, `ded4ae9`) | Result |
|---|---|
| `pnpm lint` | exit 0 (1010 files) |
| `pnpm typecheck` | exit 0 |
| `pnpm boundaries` | `import boundaries: ok`, exit 0 |
| The task's test files (`tests/unit/config/w3_*`, `tests/integration/services/w3_config_*`, `w3_brain_start*`, `w3_chat_start*`, `w3_commands_bad_config*`, `tests/security/w3_brain_entry_imports*`, `tests/security/import_boundaries*`) | 14 files, 676 tests, pass |
| Wider regression: `tests/unit/cli`, `tests/integration/cli`, `tests/integration/http/brain_server.test.ts`, all of `tests/security`, `tests/unit/config` | 66 files, 1408 tests, pass |

In the symlinked copy, `import_boundaries.test.ts › has no violations` fails with
`package-untrusted`, as the brief warned. That is the symlink, not the code.

**24 mutations of the round-2 changes:** each was applied alone, then the task's 14 test files,
`pnpm boundaries` and `pnpm typecheck` were run, then the file was restored. I compared the
restored copy with the untouched copy afterwards: no difference. **18 killed, 6 survived.**

Killed:

- M01 to M03: the second half of the rule removed, `src/cli` exempted, only `src/cli` checked.
- M04: the old plain-key pattern.
- M05: digits allowed in an unknown key.
- M08: the pattern not anchored at the end.
- M09: topic ids printed.
- M10: the optional/prefault unwrap removed.
- M11: list indexes made `(key)`.
- M14: a wrong value's path left raw.
- M15: unknown keys not filtered.
- M17 to M21: each command loads after opening the database.
- M23: admin loads a second time after opening.
- M24: the entry re-exports the lexicon loader.

**Survivors (T2A-18, Low):**

| # | Mutation | Judgement |
|---|---|---|
| M06 | the unknown-key length limit raised to 100 | **Equivalent:** `printablePath`'s 40-character `PLAIN_KEY` still turns the key into `(key)`. |
| M07 | **hyphen allowed in an unknown key** | **Real gap.** A lower-case hyphenated key (`jane-doe`) would print. Every hyphenated test key also holds capitals or digits. The code is right today. |
| M12 | the walk keeps its node instead of failing closed after an unrecognised step | **Equivalent for zod's paths:** zod only reports paths through keys the schema has. It is a defensive line. |
| M13 | **an unknown key's parent path left raw (not walked)** | **Real gap.** An unknown key inside a topic would print the topic id (`topics.jane_doe.bogus_key` instead of `topics.(key).bogus_key`). No test has an unknown key under a topic. My probe case c12 shows the right output at `ded4ae9`. |
| M16 | `Object.hasOwn` replaced by `in` | **Equivalent:** a path key is never an inherited name, because unknown keys go through `unknownKey`, not the walk. |
| M22 | admin reads the configuration before its login check | **Not protective:** both orders refuse before any write. The runbook's "checks its login first" is unpinned. |

## Limits to register in `docs/limitations.md` (exact wording)

- **L-2A-1 (T2A-11 residue, Low).** "2026-11-21, wave 3 task 2a. When the business configuration
  is not valid, the one-line refusal names an unknown key as typed when the key is 1 to 40
  lower-case ASCII letters or `_`, starting with a letter (for example `jane_doe`). Any other
  unknown key, and every topic id, is shown as `(key)`. Proving command: `pnpm vitest run
  tests/unit/config/w3_config_error.test.ts tests/integration/cli/w3_brain_start.test.ts
  tests/integration/cli/w3_chat_start.test.ts`. Layer: tested in simulation."
- **L-2A-2 (T2A-17, Low).** "2026-11-21, wave 3 task 2a. The import rule
  `brain-app-only-from-brain-cli` checks files under `src/` only. A file under `scripts/` or
  `tests/` may import `src/http/brain/app.ts` or `src/cli/brain_server.ts`, and nothing refuses
  it. Only `pnpm brain` is proved to check the business configuration before it serves calls.
  Proving command: `pnpm boundaries` and `pnpm vitest run
  tests/security/w3_brain_entry_imports.test.ts`. Layer: tested in simulation."
- **L-2A-3 (T2A-16, Medium, there before task 2a).** "2026-11-21, found in the review of wave 3
  task 2a. `loadBusinessConfig` parses `config/business/business.yaml` with the YAML library's
  default log level. A YAML warning (an unquoted value starting with `!`, which YAML reads as a
  tag; a list or map used as a key) is printed on stderr by Node as a second message, and it
  quotes the source line or the key, values included. This happens when the configuration is
  refused as well as when it loads. The one refusal line itself holds no value. Fix: parse with
  `{ logLevel: \"error\" }` and prove it in a child process. Due in the next task that changes the
  loader, and before any real call. Layer: observed in a child process of `pnpm seed` on one Mac."
- **L-2A-4 (T2A-18, Low).** "2026-11-21, wave 3 task 2a. Three properties of the configuration
  error line are right in the code but held by no test: a lower-case key with a hyphen is shown
  as `(key)`; an unknown key inside a topic shows the topic as `topics.(key)`; `pnpm admin`
  checks its login before it reads the configuration. Mutations M07, M13 and M22 of the final
  review survive. Due with the next change to `src/config/config_error.ts` or
  `src/cli/admin_server.ts`."

The runbook's step 9 should name the YAML warning (L-2A-3) when that limit is registered. As
written, it says "one line on stderr" without that exception.

## Not checked

- `pnpm admin` with a bad configuration: read, not run (it needs the login).
- A real `pnpm brain` or `pnpm chat` child process: they ran in-process, so the YAML warning was
  shown only through `pnpm seed`. It comes from the same loader.
- A *valid* file that triggers a YAML warning. I did not find one, so whether such a warning
  reaches the service journal on a successful start was reasoned from the code, not observed.
- The whole suite, `pnpm sim:all`, `pnpm test:pg`, PostgreSQL, Linux.
- The status of T2A-1 to T2A-10 beyond what the task's tests and my probes cover. I relied on
  the re-check for the rest and did not re-run its mutations.
- `cca611f` and anything else not touched by `ded4ae9`. The merge with `lane/voice` (rules.ts
  stays at exactly 400 lines).
