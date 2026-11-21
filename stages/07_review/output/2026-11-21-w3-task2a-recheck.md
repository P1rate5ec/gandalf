# Wave 3, task 2a: re-check of fix round 1

- Re-checked: commit `fd8692a` on `w3/policy`, against `be0ddc0`, restricted to the task's own
  files (17 files, +1294/-178). Task 4's commits in between were not reviewed.
- Same reviewer as the first review; wrote none of the code. Two new copies of the tree at
  `fd8692a`, each made with `mktemp -d`: one with a real copy of `node_modules` (so the boundary
  checker reads true), one with a symlink (for child-process runs). The lane was not modified and
  nothing was run inside it. No `.env*` file was opened. No login was created or read.
- Date: 2026-11-21. Layer of every claim: **tested in simulation, on one Mac**.

## Verdict: one last round

Every finding of the first review that was ruled into this round is closed, with my own evidence.
The round is good work: the refusal now touches nothing, and the real entrypoint is under test.

Two new findings keep it from closing, both small (a few lines and one test each):

- **T2A-11:** an unknown key made of plain characters is printed as typed. A phone number, an
  access-key-shaped string and a person's name written as keys all reached stderr in my run.
  The round's own criterion ("secret-looking keys print as `(key)`") does not hold for them.
- **T2A-12:** the new boundary rule can be walked around through the one file it allows. An alias
  exported from `brain_server.ts` and a second command that imports it passed lint, typecheck,
  boundaries and every test.

If the coordinator would rather register both as limits than fix them, nothing else stands in
the way of closing 2a; T2A-13 to T2A-15 are Low or information.

## Correction to my first report

The first review's file says 12 of my mutations survived; my closing message said 11. Twelve is
right (R1, R3, R4, R5, R7, R8, R10, R11, R15, R16, R17, R20). All twelve were re-run here.

## Status of T2A-1 to T2A-8

| Finding | Status | My evidence |
|---|---|---|
| T2A-1 the wiring test can be fooled | **Closed for the three ways I showed; one way left (T2A-12)** | R1 (flag only in a comment) is now killed by the real-entrypoint test. R3 (renamed import) and R4 (space) still pass the tests but `pnpm boundaries` exits 1 with `brain-app-only-from-brain-cli`. |
| T2A-2 the entrypoint's refusal path unpinned | **Closed** | R15 (refusal swallowed, exit 0), R11 (natural exit) and R16' (configuration loaded after the lock) are killed by `tests/integration/cli/w3_brain_start.test.ts`. |
| T2A-3 refusal after the lock and the migration | **Closed** | My probe through the real top level: one stderr line, stdout empty, `exit(1)`, no spool directory, no lock, no database directory, `openDatabase` never called, app never built. The runbook's words now match. N9 (configuration loaded after the database is opened) is killed. |
| T2A-4 nothing limits a note's `from` and `to` | **Closed** | A closed keyword list; `from` outside it is recorded as `unreadable`; `to` or `path` outside it throws before the first row. N4 and N10 killed. See item 5 below and T2A-13. |
| T2A-5 six unpinned properties | **Four closed, two carried to task 3a as ruled** | R5 (no transaction), R10 (brain warning dropped), R17 (list not frozen), R20 (chat prefix) killed. R7 (simulator audit call removed) and R8 (chat audits before `migrate`) still survive: neither can fail until a value is coerced. See T2A-14. |
| T2A-6 the words | **Closed** | "must not take bookings yet"; the runbook quotes it and the test holds the quote. |
| T2A-7 rows repeated at every start | **Deferred to 3a by ruling** | Not recorded anywhere I could find at `fd8692a` (T2A-14). |
| T2A-8 a bad configuration gives no path or key | **Closed for values, paths and parser text; open for plain-looking keys (T2A-11)** | See "The configuration error" below. |

## What was run

| Check | Result |
|---|---|
| `pnpm lint` | exit 0 (1006 files), before my probe files were added to the copy |
| `pnpm typecheck` | exit 0 |
| `pnpm boundaries` (real `node_modules` copy) | `import boundaries: ok`, exit 0 |
| The task's test files, `tests/unit/config/`, `tests/security/import_boundaries*` | 23 files, 819 tests, pass |
| Existing tests of the touched files, all of `tests/security/`, `tests/integration/cli/`, `tests/unit/cli/`, the brain HTTP test, the registry test, `tests/e2e/fixtures.test.ts`, `tests/integration/evals/`, the demo-business test | 77 files, 1874 tests, pass (my probe files are not in that run) |
| My 12 earlier survivors, re-run | 10 killed (8 by tests, 2 by the boundary checker), 2 survive as ruled (R7, R8) |
| 9 new mutations of the fix round (N1, N2, N3, N4, N6, N7, N8, N9, N10) | all killed |
| Real-entrypoint probe: brain 7 files, chat 6 files | see below |
| Four commands as real child processes, three bad files each | see below |
| 16 planted imports of the call app | 15 refused, 1 passes (T2A-12) |

Probe files (in my copies, not in the lane):
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-recheck-0beYRpBG/tests/probe_t2a/recheck.test.ts` (brain and chat on bad files)
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-recheck-0beYRpBG/.probe/mut2.py` (mutations)
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-recheck-0beYRpBG/.probe/plant.py` (planted imports)
- `/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/t2a-recheck-cmds-sOREaBBi/.probe/run_cmds.py` (child-process runs)

One of my own mistakes, so nobody repeats it: the first form of the brain probe called
`vi.resetModules()` and showed `brain: failed: ConfigError` with stack frames. That was the probe
loading `config_error.ts` twice, so `instanceof` failed. Importing the entry with a fresh query
string, as the implementer's test does, gives the one-line result. The four real child processes
confirm `runCli` recognises the error in a real process.

## Item 2: `prepareServices` and the identity guard

- It does what it says: a spread copy, a configuration parsed elsewhere and a refused
  configuration are all refused (N1, the guard removed, is killed by two tests).
- It is not what keeps a real-call server behind the check, and should not be described as that.
  `ServiceDeps` is a plain interface and `buildBrainApp` takes any of them; a command can write
  `{ db, clock, ids, config: loadBusinessConfig() }` by hand, and `auditConfigCoercions` is
  exported with no guard (the simulator needs it). What holds the gate is who may import
  `src/http/brain/app.ts` and the real-entrypoint test. The guard catches a mistake inside the
  brain or the chat, nothing more. See T2A-12 for the hole in the import rule.
- The guard binds the object, not its content. A loaded configuration is not frozen, so code
  holding it can set `scheduling.enabled` after the check and still pass. By reading only; it
  takes a cast-free assignment because zod's output type is not read-only. Low; freezing the
  configuration in `loadCallConfig` (deeply) would close it, and is worth doing in task 7 when
  the function is rewritten.
- As a trap for maintainers: mild. Tests pass a `load` function, so they never fight it. The
  simulator and the evaluation harness do not call `prepareServices` at all. The one way to trip
  on it is a test that resets the module registry between `loadCallConfig` and `prepareServices`
  (a second `WeakSet`); the failure is loud and names the cause in the error's message, though
  `runCli` prints only `failed: Error` and the frames.

## Item 3: the boundary rule

Planted one at a time in the copy with real dependencies; `pnpm boundaries` on each:

| Plant | Result |
|---|---|
| direct import from a new `src/cli` file | refused, `brain-app-only-from-brain-cli` |
| renamed import | refused, same rule |
| a barrel `src/http/brain/index.ts` re-exporting the app | refused, at the barrel |
| a barrel elsewhere (`src/http/barrel.ts`) | refused |
| `export { buildBrainApp } from` in a new file | refused |
| dynamic `import("../http/brain/app.js")` | refused, same rule |
| dynamic import with a computed specifier | refused, `non-literal-load` |
| `createRequire` + `require` | refused, same rule plus `non-literal-load` |
| type-only import | refused, same rule (stricter than needed; no such import exists today) |
| a path with `..` and `./` | refused |
| other letter case (`../http/Brain/APP.js`) | refused (and `tsc` errors) |
| `.ts` extension | refused (and `tsc` errors) |
| an index file imported by its path | refused, at the index file |
| from `src/receptionist` | refused |
| a symlink to `app.ts` | refused, with `src-layout` |
| **an alias exported by `brain_server.ts`, imported by a second command** | **passes** (T2A-12) |

`tests/security/import_boundaries_rules.test.ts`: 15 lines added, none removed; the one new
fixture is the only change. N6 (the rule never fires) is killed by that fixture.
(`tests/security/public_scope.test.ts` also differs between the two commits; that is task 4's
RED commit `6ed7ca6`, not this round.)

**`rules.ts` at exactly 400 lines, and the merge with the other lane.** The lane that splits the
package tables out is `lane/voice` (5 commits ahead; it moves them to
`scripts/import_boundaries/rules_packages.ts` and adds a rule `voice-loop-isolated`). What the
merge will need:

- `rules.ts`: both sides add one entry to `RULES`, a few lines apart. An in-memory trial merge
  did not report it as a conflict. The merged file comes to about 368 lines, so the size limit
  stops being a concern once that lane lands; until then `rules.ts` has no room for one more line.
- `direct.ts`: both sides add a clause to `directRules` at the same place and this round adds two
  constants under the import block the other lane edits. The trial merge auto-merged it; read the
  result by eye, since the two clauses sit back to back.
- `docs/architecture.md`: **a real conflict** (both sides edit the same sentence listing the
  direct rules). Keep both rule names.
- `tests/security/import_boundaries_rules.test.ts`: both sides add a fixture to the same record,
  15 lines each, in neighbouring places. Keep both.
- After the merge: `pnpm boundaries` and `tests/security/import_boundaries*` again. The voice
  lane's harness reaches the brain over HTTP and its own rule forbids it project imports, so it
  should not meet this rule; that is worth one look, not an assumption.
- Disclosure: the trial merge was `git merge-tree --write-tree`, which changes no branch, index or
  worktree but does write unreferenced objects into the object store. I ran it once and captured
  only the first lines of its output, so the conflict list above may be incomplete.

## Item 4: the configuration error

Sentinel text placed in failing values, in a YAML syntax error, and in keys. The configuration
file sat in a directory named after a person.

**Brain (real top level, in-process) and chat (real `runChatCli`):** for every file, exactly one
line on stderr, stdout empty, exit 1 (chat returns 1), no stack frame, no absolute path, no parent
directory name, no parser text, no escape character, no database opened and, for the brain, no
spool directory and no lock.

| File | Line (after `brain: ` or `chat: `) |
|---|---|
| sentinel in three values | `...file business.yaml is not valid... Correct these settings in it: business.name, locale.currency, scheduling.enabled.` |
| a key with a line break and a forged `brain:` line, a 10,000-character key, a key with a space, a key starting with an escape character, `__proto__` | `...: (key), __proto__.` |
| not YAML | `...is not valid YAML (line 1)...` |
| a document that is one bare string | `...: (root).` |
| missing file | `...cannot be read...` |
| **keys `4165550199`, `AKIAIOSFODNN7EXAMPLE`, `jane-doe-<sentinel>`, `sk_live_<sentinel>4eC39Hq`** | **all four printed as typed** (T2A-11) |

**The other commands that load the configuration inside `runCli`.** There are five:
`pnpm seed`, `pnpm spool:replay`, `pnpm retention:purge`, `pnpm contact:delete`, `pnpm admin`.
(`ui:preview` and its data step parse a fixed object, not the file.)

Four were run as real child processes with a clean environment, a temporary database directory
and three bad files each (invalid with sentinel values and hostile keys; not YAML; missing):

| Command | Exit | stderr | stdout | Sentinel, absolute path, long key | Opened or written before the line |
|---|---|---|---|---|---|
| `seed` | 1 | one line, the right one of the three | empty | none | the database: directory created and migrated (22 files) |
| `spool:replay` | 1 | one line | empty | none | the same |
| `retention:purge` | 1 | one line | empty | none | the same |
| `contact:delete` | 1 | one line | empty | none | the same |

So the line is clean everywhere, and the runbook's caution is confirmed as fact: each of the four
opens and migrates its database before it reads the configuration (T2A-15).

`pnpm admin` was **not run**: it refuses to start without the inspection login, which only Bobby
creates. By reading `src/cli/admin_server.ts:49-68`: the login is checked first, then the
database is opened (and migrated), then the configuration is loaded inside the `try` that closes
the app and the database; the error reaches the same `runCli` branch.

No command writes the line to a log: `loadCallConfig` throws before the brain logs anything, and
the four commands printed nothing but the line.

## Item 5: the closed keyword list

- A note whose `to` or `path` is outside the list throws `CoercionNoteRefused` before the first
  row; all notes are checked before the transaction opens. Held by tests (N10 killed).
- Who must extend it: whoever adds a coercion. Task 3a for `scheduling.self_service_changes`
  (its two keywords are already in the list); task 7 for whatever the appointment-type rule
  coerces. The list's comment says so.
- Is a forgotten `to` loud? Yes. The brain exits 1 at start with
  `brain: failed: CoercionNoteRefused` and stack frames, after the lock and the database are
  opened (the existing paths close and release them); the chat fails the same way; the simulator
  fails the fixture, so `pnpm sim:all` and the gate catch it before anything ships, provided the
  task adds a fixture that coerces.
- Is a forgotten `from` loud? **No** (T2A-13): it is recorded as `unreadable`, which is the
  designed treatment of somebody's text but is also what a real keyword becomes when nobody added
  it to the list.

## New findings

### T2A-11 (Low to Medium): an unknown key of plain characters is printed as typed

Evidence: the brain and the chat, on a file whose top-level keys are `4165550199`,
`AKIAIOSFODNN7EXAMPLE`, `jane-doe-SENTINELVALUE9f3a` and `sk_live_SENTINELVALUE9f3a4eC39Hq`,
print `Correct these settings in it: 4165550199, AKIAIOSFODNN7EXAMPLE, jane-doe-SENTINELVALUE9f3a, sk_live_SENTINELVALUE9f3a4eC39Hq.`
`PLAIN_KEY` (`config_error.ts:30`) accepts any 1 to 40 letters, digits, `_` and `-`. A key is
somebody's text as much as a value is: a line pasted in the wrong place, or a value whose colon
landed on the wrong side, arrives as a key. The runbook describes the rule honestly ("letters,
digits, `_`, `-`, at most 40"), so this is a gap against the round's stated aim, not a false
document. stderr of the brain goes to a service journal.

Exact fix: treat an *unknown* key more strictly than a path the schema produced. In
`parseDocument` (`business.ts`), for an `unrecognized_keys` issue, name the key only when it
matches `^[a-z][a-z_]{0,39}$` (the shape of every key the schema has, bar the digits of
`transfer_target_e164`, which is a known key and never arrives this way); otherwise push the
parent path with a marker that prints as `(key)`. One test with the four keys above: none appears
in the line. What remains after the fix, to state in the runbook: a lower-case word typed as a
key (and a valid topic id) is still printed.

### T2A-12 (Medium): the boundary rule is walked around through the file it allows

Evidence: with `export const callApp = buildBrainApp;` added to `src/cli/brain_server.ts` and a
new `src/cli/second_brain.ts` that imports `callApp` from `./brain_server.js` and calls it,
`biome check` on both files exits 0, `tsc` exits 0, `pnpm boundaries` prints `ok`, and
`w3_brain_start`, `w3_chat_start`, the source-reading test and all of `tests/security` pass. A
re-export line (`export { buildBrainApp } from "../http/brain/app.js"`) passes the same way. (A
wrapper function that writes `buildBrainApp(` a second time is caught by the source-reading test;
an alias is not.) `chat.ts` already imports `brain_server.ts`, for `loadEmergencyLexicon`, so
importing the entry looks normal.

The rule is on one edge of the graph; the claim in `config_audit.ts:26-30` is about every chain.

Exact fix, either:

1. The small one: a test that pins what `brain_server.ts` exports,
   `Object.keys(await import(".../brain_server.js")).sort()` equal to
   `["brainStartupProblem", "loadEmergencyLexicon", "refuseSchedulingNotReady"]`. No change to
   `rules.ts`, which has no room.
2. The right one, when `rules.ts` has room after the voice lane merges: move
   `loadEmergencyLexicon` to a file of its own, and add a second clause to the same rule: no file
   under `src/` imports `src/cli/brain_server.ts`. Then nothing can reach the app through the
   entry at all.

### T2A-13 (Low): a keyword missing from the list on the `from` side fails silently

Evidence: `auditableNote` (`config_audit.ts:126`) records any `from` outside the list as
`unreadable`. If task 3a or 7 coerces from an enum member that nobody added to
`COERCION_KEYWORDS`, the start succeeds and the audit row says `unreadable` for a value that was
perfectly readable. Nothing fails.

Exact fix: in the task that adds a coercion, a test per setting that walks every member of the
setting's enum through the loader and asserts the exact row (`from` equal to the member). Better,
build the list from the schema's enums so it cannot fall behind. Write it into task 3a's step 1.

### T2A-14 (Low): the things deferred to task 3a are not written down where 3a will find them

Evidence: searching `docs/` and `knowledge/` at `fd8692a` for T2A-4, T2A-5 and T2A-7 finds only
my first review. Four things now wait for task 3a: change-driven audit rows (T2A-7); a fixture
that proves the simulator's audit call (R7); the chat auditing after `migrate` (R8); the enum
walk of T2A-13.

Exact fix: add them to task 3a's step 1 in `docs/superpowers/plans/2026-11-15-k1-w3-policy.md`
before 2a is marked closed. (The coordinator may hold this in an uncommitted file; I could only
read the commit.)

### T2A-15 (Low, confirmed by running): four commands migrate the database before they read a bad configuration

Evidence: the child-process table above. `seed`, `spool:replay`, `retention:purge` and
`contact:delete` each create and migrate the database, then print the one line and exit 1;
`admin` does the same by reading. The runbook says "they may have opened their database first";
it is every one of them, and the migration runs.

Exact fix (a follow-up, not this task): in each of the five, load the configuration before
`openDatabase`, one moved line each; until then change the runbook's "may have" to "do, and the
database is migrated unless `DATABASE_MIGRATE=off`", and register it in `docs/limitations.md`.

## Not checked

- `pnpm admin` with a bad configuration (needs the login only Bobby creates): read, not run.
- A real `pnpm brain` child process (needs a provider key), PostgreSQL, Linux, a container, the
  stop sequence (SBR-7 stays open).
- The whole suite, `pnpm sim:all`, `pnpm test:pg`.
- Task 4's commits, and `lane/voice` beyond its diff of the checker's files.
- The full conflict list of the trial merge (only its first lines were captured).
- A configuration mutated in place after `loadCallConfig`: reasoned from the code, not run.
- Wall-clock behaviour of anything.
