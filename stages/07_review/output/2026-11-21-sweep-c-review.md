# Sweep C: independent review (2026-11-21)

Reviewed: `lane/sweep-c`, commit `d380789`. Reviewer wrote none of the code. Everything below was
run in a real copy of the lane outside any checkout (`.git` left out); the lane itself was not
changed apart from this file. Layer claimed by this review: **tested in simulation** only.

## Verdict: APPROVED WITH FIXES

- **N1 (card redaction): no difference found and no card window left unredacted.** The new span
  finder gives the old one's spans on 4,704,498 runs and the old text and count on 550,000 texts.
  No High finding.
- **One Medium (SCR-1):** the new `starting` sentence tells the operator to remove breaker files
  when "this refusal repeats", with no check. Followed while a brain really is mid-take-over, it
  ends with two brains holding one spool directory (reproduced).
- **Five Low** (stale records, two test gaps, a fragile one-liner, one more inherited-property
  read) and three informational notes.

Fix SCR-1 before the merge. SCR-2 to SCR-4 are small and belong in the same round.

## What was checked and what came out

| Item | Result |
|---|---|
| N1 equivalence, span level | 4,704,498 runs, 0 differences, 0 surviving windows |
| N1 equivalence, text level | 550,000 texts, 0 differences in text or count |
| N1 cost | linear: at most 112 reads of `digits` per group on the worst shape found |
| SBD-1 | defect reproduced over a real socket with the fix line removed; gone with it |
| SBD-1 "no route abandons the events before the first `next()`" | holds (see below) |
| SBD-2 | text is pinned, but the advice is unsafe in one branch (SCR-1) |
| SBD-3, SAC-3 | pins kill their mutations |
| H1C-4 | fix kills its mutations; one more inherited read found elsewhere (SCR-5) |
| `pnpm lint`, `pnpm typecheck`, `pnpm boundaries` | all pass (1,000 files checked; `import boundaries: ok`) |
| Focused tests | 54 files, 2,035 tests, all pass |
| `tests/unit/safety/` (frozen) | 0 lines changed against the parent; green |

Focused test command (in the copy):
`vitest run tests/unit/card_redaction tests/unit/safety tests/unit/cli tests/unit/contact tests/unit/http tests/unit/receptionist/sac3_closed_set_no_coercion.test.ts tests/unit/receptionist/sweep_a_r1_reason_closed_set.test.ts tests/integration/http/sbd1_start_stream_closed.test.ts tests/integration/http/sb1r2_capture_work.test.ts tests/integration/http/brain_calls.test.ts tests/integration/http/brain_streaming.test.ts tests/security`

The whole suite was not run (other agents were working on the machine).

## Findings

### SCR-1 (Medium): the `starting` line's "or this refusal repeats" branch can put two brains on one spool directory

`src/cli/brain_spool_lock.ts:59` now ends: "If pid N is not a brain, or this refusal repeats,
remove the files named brain.lock.*.break* from the spool directory."

The second branch has no condition. The sibling `breaker_files` line and runbook step 4 both say
"check that no brain is starting on this spool directory, then remove". A refusal also repeats when
pid N **is** a brain that is slow or stalled inside its take-over (a hung process, a slow shared
filesystem). That is exactly when removing its breaker file is unsafe.

What the protocol does (`src/adapters/spool/lock_file.ts` `breakDead` and `removeIfStill`): brain A
creates `brain.lock.<dead token>.break`, reads `brain.lock`, sees the dead token, then unlinks
`brain.lock`. The breaker file is the only thing that stops a second taker doing the same between
A's read and A's unlink.

Reproduction (`poc/zz_review_sbd2_race.test.ts` in the review scratchpad; passes, meaning the bad
outcome happens):

1. `brain.lock` names a dead pid.
2. Brain A starts its take-over and is held between its read and its unlink.
3. Brain B is refused `starting`.
4. The operator removes `brain.lock.*.break*`, as the new sentence says.
5. Brain B starts: it breaks the dead lock itself and gets `status: "held"`.
6. Brain A goes on: it unlinks `brain.lock` (now B's) and gets `status: "held"` too.

Both processes hold the lock. That is the SBR-1 case the breaker file exists to prevent.

For a person the window is short when A is healthy. It is as long as the stall when A is not, and
the sentence invites a wrapper script that removes the files on every refusal.

**Fix asked for.** Replace the sentence with one that keeps the check and drops the unconditional
branch, in all three places (the source, the pinned `STARTING_HERE` constant in
`tests/unit/cli/sb1_brain_spool_lock.test.ts`, the runbook quote in section 5a):

> If pid N [on host H] is not a brain, check that no brain is starting on this spool directory,
> then remove the files named brain.lock.*.break* from the spool directory.

Reuse the existing `${where}` so the other-host form names the host. A pid that has stopped needs
no sentence: the next start passes over a provably dead breaker by itself.

### SCR-2 (Low): the records still say these items are open, and runbook steps 4 and 5 now contradict the code

The lane changed the runbook quote only. Still stale:

- `docs/runbooks/operations.md` step 4 (line 427): "SBD-2, registered: ... the `starting` line does
  not say so". It now does.
- `docs/runbooks/operations.md` step 5 (line 438): "suspect SBD-1 (registered: a start stream
  closed before it was read leaves a count above zero)". Fixed in this lane.
- `docs/limitations.md` lines 822 to 841, 1092, 1107, 1144, 1206 to 1212, 1253, 1269 to 1271: N1,
  SBD-1, SBD-2, SBD-3, SAC-3 and H1C-4 are all still listed as registered and not fixed.

**Fix asked for.** Update both files in this lane or at the merge, each entry dated and stating the
layer (implemented, tested in simulation), with the proving command.

### SCR-3 (Low, test gap): the linearity pin only uses one-digit groups

`tests/unit/card_redaction/n1_redaction_linear.test.ts` builds every run from one-digit groups.
With one-digit groups a window always lands exactly on each length, so the early exit in
`windowEnd` (`if (digits.length > count) return -1;`) is never needed.

Mutation N1-g removes that line. All 519 tests in `tests/unit/card_redaction` and
`tests/unit/safety` still pass, and the finder is quadratic again for the ordinary written form:

| Shape | Unmutated, reads per group | Mutant N1-g, reads per group at 1,000 / 2,000 / 4,000 groups |
|---|---|---|
| 4-digit groups | 31.0 | 3,007 / 6,007 / 12,007 |
| 3-digit groups | 40.0 | 2,513 / 5,013 / 10,013 |
| mixed 5 and 2 digits | 34.5 | 2,511 / 5,011 / 10,011 |

**Fix asked for.** Add three shapes to `SHAPES`: 4-digit groups, 3-digit groups, and alternating
5-digit and 2-digit groups (digits that pass no Luhn window, for example all ones). The existing
bound of 150 reads per group holds for all three.

### SCR-4 (Low): the SBD-1 line is correct but its two safety properties are unpinned, and the one-line form hides them

`src/http/brain/live_calls.ts:186`:
`await greeting.return?.(undefined).catch(() => undefined); // SBD-1: ends its capture count`

Two mutations survive the 22 tests of `sbd1_start_stream_closed`, `sb1r2_capture_work` and
`brain_calls`:

- **SBD1-d** (the `.catch` removed). If closing the greeting ever rejects, `release()` is skipped
  and the call's turn lock is held for good. The `.catch` is what guarantees the release, and no
  test says so.
- **SBD1-b** (`release()` moved before the close). The lock would be free while the greeting is
  still closing.

No real rejection path was found today (the session's generators have no throwing clean-up), so
this is about the next change, not a live defect. Swallowing the error is consistent with
`ndjson.ts` `release`, which does the same for every turn stream.

File size: `live_calls.ts` is 401 lines against the 400-line guide (`app.ts` is already 408). No
check enforces it.

**Fix asked for.** Move the greeting-driving generator out of `start()` into a small module of its
own (for example `src/http/brain/greeting_events.ts`:
`greetingEvents(first, greeting, onClosed)`), written so the order is visible:

```ts
} finally {
	try {
		await greeting.return?.(undefined); // SBD-1: ends its capture count
	} catch {
		// the greeting is being abandoned
	} finally {
		onClosed(); // release the turn lock, stamp the activity time
	}
}
```

That brings `live_calls.ts` back under the guide and makes the helper testable with a hand-made
generator. Pin both properties there: a greeting whose `return` rejects still runs `onClosed`, and
`onClosed` runs after the greeting's own `finally`.

### SCR-5 (Low, pre-existing, outside the diff): one more inherited-property read, reachable, harmless today

Look-ups by a key that comes from text, in `src/domain/contact/`, `src/domain/safety/` and
`src/receptionist/`:

| Place | Key | Caller can reach an inherited name? |
|---|---|---|
| `src/domain/safety/number_words.ts:189` `WORD_TABLE[item.word]` | any `[A-Za-z]+` word, lower-cased | **Yes**: the word "constructor" |
| `src/domain/contact/email.ts:20` | fixed in this lane (`Object.hasOwn`) | No |
| `src/domain/contact/email.ts:63` `SYMBOL_WORDS[char]` | one character | No |
| `src/domain/safety/card_redaction_of.ts:66` `DIGIT_OF_WORD[token.toLowerCase()]` | a match of `DIGIT_TOKEN` (a digit or a digit word) | No |
| `src/domain/safety/redact_card_numbers.ts:74` `DIGIT_WORDS[word.toLowerCase()]` | regex group limited to digit words | No |
| `src/domain/safety/mask_contact_data.ts:95` `DIGIT_WORDS[lower]` | regex group built from the table's own keys | No |
| `src/domain/safety/commercial_terms.ts:137` `TERM_PATTERNS[baseTerm]` | a constant list | No |
| `src/receptionist/fallback_mode.ts:78`, `src/receptionist/finalize.ts:59` | already `Object.hasOwn` | No |

For `number_words.ts:189`, "constructor" finds the `Object` function, which is truthy. The token is
pushed with no `cls`. Today that behaves like an ordinary word: over 188,594 word sequences
`findSpelledNumbers` gave the same result with "constructor" as with a same-length nonsense word.
It is one refactor away from mattering, in the money-claim guard of a construction company.

**Fix asked for.** `Object.hasOwn(WORD_TABLE, item.word)` before the read, or build the table with
`Object.create(null)`, with a pin that "constructor" is a plain word. `docs/limitations.md` line
841 ("the number-word classifier is not affected") should say "reads the inherited name, with no
effect today".

### SCR-6 (Low, pre-existing, identical in old and new): a digit word glued to digits is not read as a digit

Found by re-reading the redacted output. Not caused by N1: the old implementation gives the same
text in every case.

| Input | Output (old and new) |
|---|---|
| `card four111 1111 1111 1111` | unchanged: the whole number stays |
| `card 4111 1111 1111 111one` | unchanged |
| `4111 1111 1111 111 one4111 1111 1111 1111` | `4111 1111 1111 111 one[card number removed]`: the first number stays |

Cause: `GROUP_PATTERN` needs a word boundary on both sides of a digit word, and there is none
between a letter and a digit. In the fuzz run 382 of 400,000 texts left such a number; with a space
put at every letter-digit boundary, 0 of 150,000 did.

A transcriber is unlikely to write this form. **Asked for:** register it in `docs/limitations.md`
beside the existing "digits split by other words" gap; no change in this lane.

### SCR-7 (Info): N1 notes

- **Constant factor.** A run with no card costs more than before: one-digit groups that pass no
  window take 112 reads per group against 20 (each of the seven passes rebuilds its window from
  the start). Still linear and small in absolute terms.
- **Empty groups.** The exported `findCardSpans` is quadratic for groups with no digits (3,503
  reads per group at 1,000 groups, 28,003 at 8,000). `findGroups` never builds one, so the public
  redaction cannot reach it. The doc comment could say the groups must be non-empty.
- **Doc comment.** "without scanning any group more than once per length" is not right: a group is
  read up to 19 times per length. "a bounded number of times per length" is.
- **Export surface.** `findCardSpans`, `Group` and `Span` are imported only by
  `tests/unit/card_redaction/`. `src/domain/safety/index.ts` does not re-export them. Nothing in
  `src/`, `scripts/` or `evals/` imports the reference copy. No check would stop `src/` importing
  from `tests/`; only the comment in `n1_reference.ts` says not to.

### SCR-8 (Info, test gap): the lower-casing in `symbolOfWord` is unpinned in `tests/unit/contact`

Mutation H1C4-d (`const word = token;`) passes all 98 tests there. No case speaks a table word in
capitals. **Asked for:** one case, for example `john AT example DOT com` giving
`john@example.com`. Other directories were not searched for a kill.

### SCR-9 (Info): the base commit

The lane's parent is `fba2d3c`, not `d288e6c`. `d288e6c` is a sibling commit that adds 23 lines to
the session log; `git diff d288e6c d380789` shows them as removed. `src/` and `tests/` are
identical in the two, so nothing in this review depends on it. The merge must keep those lines.

## N1 in detail

**Why the two rules agree.** Both take windows in one order (longer first, then earlier start) and
skip a window that overlaps one already taken. The old code reaches that order by recursion: the
best window of a segment comes first in the order among the windows inside the segment, and a
window that straddles a segment edge overlaps a window taken earlier. A window is rejected in
either rule only by an earlier window in the same order, so by induction on the order the taken
sets are equal. A window on the left side and one on the right never overlap, so the order in which
the two sides are visited cannot change which windows are taken.

**Fuzzing** (reviewer's own generators and Luhn check; a different random generator and seeds from
the implementer's; old function taken from `git show d288e6c:src/domain/safety/redact_card_numbers.ts`):

| Set | Cases | Differences | Windows left outside every span |
|---|---|---|---|
| Exhaustive: one-digit groups over {0, 5}, every run of length 13 to 20 | 2,088,960 | 0 | 0 |
| Exhaustive: zeros in groups of 1, 2, 3, 5, 7 or 13 digits, up to 8 groups (every 13 to 19 digit window is valid) | 2,015,538 | 0 | 0 |
| Random runs: zero runs, repeated numbers, numbers nested in zero padding, chained overlapping numbers, narrow alphabets, 13 group-size mixes, some empty groups | 600,000 | 0 | 0 |
| Texts through `redactCardNumbers`: digits, digit words, "oh", double and triple, full-width, Arabic-Indic and Devanagari digits, zero-width joins, 36 separators, separator words, 24 and 25 character gaps, security-code phrases | 400,000 | 0 | see SCR-6 |
| The same texts with a space at each letter-digit boundary | 150,000 | 0 | 0 |

3,868,209 of the runs held at least one card and 1,768,497 held several; 322,076 of the first
400,000 texts were redacted and 286,719 had several redactions.

The "nothing left" check is independent of the old code: after the spans are taken, no window of
13 to 19 digits on group boundaries, made only of groups outside every span, passes Luhn.

**Cost, counted as reads of `digits` per group:**

| Shape | New at 1,000 / 2,000 / 4,000 / 8,000 groups | Old at 1,000 / 2,000 / 4,000 |
|---|---|---|
| one-digit zeros | 1.5 / 1.1 / 1.1 / 1.0 | 526 / 1,053 / 2,105 |
| one-digit ones (worst found) | 111.1 / 111.6 / 111.8 / 111.9 | 19.8 / 19.9 / 20.0 |
| one-digit, a 3 every seventh | 55.8 / 56.0 / 56.2 / 56.1 | 610 / 1,223 / 2,447 |
| alternating 1 and 12 digits | 22.5 / 22.5 / 22.5 / 22.5 | 3.5 / 3.5 / 3.5 |
| 19-digit groups, 200-digit groups | 7.0 at every size | 2.0, 1.0 |

No timing was used anywhere.

## SBD-1 in detail

**The defect over HTTP.** A plain early disconnect does not trigger it. Traced on a real socket:
with the client gone before the first byte, at the first byte, or half-closed, the server still
drains all four greeting events and the stream ends normally. The greeting is small and its events
arrive without a pause.

The pause that matters is the store of the greeting turn (`persistTurn` to `appendTurn`), which
sits between the last `say` and `turn_end`. Reproduction
(`poc/zz_review_sbd1_http.test.ts`): a listening brain app, a raw socket, the second transaction of
the start held at a gate; the client reads the `say` lines and destroys the socket; the gate opens.

- Fix line removed: `busy` stays `true` (`expected { perStart: 2, busy: true } to deeply equal { perStart: 2, busy: false }`).
- With the fix: `busy` is `false`; the test passes.

So the real trigger is a transport that drops the start request between the greeting's words and
its `turn_end`. With a networked database that gap is wider than in the embedded one, which is
probably why the earlier check did not reach it in three tries.

**"No route abandons the events before the first `next()`."** Holds.

- `POST /v1/calls`: after `await calls().start(...)` the only statement before
  `ndjsonStream` (which calls `events.next()` at once) is `logger?.info(...)`.
- `POST /v1/calls/:id/input` and `/transfer-result`: `ndjsonStream` is called in the same
  synchronous stretch as `beginInput` / `transferResult`.
- A client that disconnects or aborts does not stop a Fastify handler, so the handler still reaches
  `ndjsonStream`. Its `close` handler then calls `events.return()` on a generator that has already
  been started.

In process the claim's premise is true: `events.return()` before any `next()` leaves `busy()`
true (asserted in `poc/zz_review_sbd1_edges.test.ts`). The only way there over HTTP is a logger
that throws in that one call, which is not a real request path.

**Double close and rejections.** `return` twice, `return` after the stream was read to its end, and
`throw` into the events all leave the count at zero, give back the consumer's error, and raise no
unhandled rejection (same file, passes).

## Mutation table

Each mutation was applied to the copy, the named tests run, and the file restored from the lane.

| Id | Mutation | Tests run | Result |
|---|---|---|---|
| N1-a | shortest length first | card_redaction, safety | killed (8) |
| N1-b | latest start first | same | killed (6) |
| N1-c | overlap check dropped | same | killed (5) |
| N1-d | `taken[from]` shortcut dropped | same | **survived**: equivalent (the overlap check covers it) |
| N1-e | 13-digit pass skipped | same | killed (5) |
| N1-f | 19-digit pass skipped | same | killed (8) |
| N1-g | `windowEnd` keeps scanning past the length | same | **survived**: SCR-3 |
| N1-h | last group of a window not marked taken | same | killed (7) |
| N1-i | overlap check misses the last group | same | killed (5) |
| N1-j | Luhn not checked | same | killed (10) |
| N1-k | spans returned in reverse order | same | killed (4) |
| N1-l | only the first window per length taken | same | killed (7) |
| N1-m | whole finder replaced by the old one | card_redaction | killed (9, all in the linear test, by count) |
| SBD1-a | fix line removed | sbd1, sb1r2_capture_work, brain_calls | killed (3) |
| SBD1-b | lock released before the greeting is closed | same | **survived**: SCR-4 |
| SBD1-c | greeting closed but not awaited | same | killed (3) |
| SBD1-d | `.catch` removed | same | **survived**: SCR-4 |
| H1C4-a | inherited read back in both places | tests/unit/contact | killed (6) |
| H1C4-b | inherited read in `hasSpokenWord` only | same | killed (3) |
| H1C4-c | inherited read in the join only | same | killed (6) |
| H1C4-d | lower-casing dropped | same | **survived**: SCR-8 |
| SBD2-a | new sentence removed | tests/unit/cli | killed (1) |
| SBD2-b | sentence names `brain.lock` instead | same | killed (1) |
| SBD3-a | a rejection does not end the count | sbd3 | killed (14) |
| SBD3-b | `track` returns a derived promise | same | killed (1) |
| SBD3-c | `during()` not tracked | same | killed (10) |
| SAC3-a | reason membership by `String(value)` | sac3 | killed (84) |
| SAC3-b | category membership by `String(value)` | same | killed (32) |
| SAC3-c | loop hands `String(error.reason)` | same | killed (12) |
| SAC3-d | loop hands `String(category)` | same | killed (8) |

30 mutations: 25 killed, 5 survived (1 equivalent, 4 to pin). No new test file is unable to fail.

**Survivors to pin:**

1. N1-g: multi-digit shapes in the linear test (SCR-3).
2. SBD1-d: a greeting whose `return` rejects still releases the turn lock (SCR-4).
3. SBD1-b: the lock is released after the greeting has closed (SCR-4).
4. H1C4-d: a table word spoken in capitals (SCR-8).

**Load sensitivity of the new tests.** None found. No new test reads a clock, sleeps for an amount
of time, or sets a bound below the default 90 s. Waits are for promises the code under test
settles, or one `setImmediate` turn. The linearity test counts reads.

## Not checked

- The whole suite, `pnpm check`, the PostgreSQL proofs, the e2e tests.
- Anything on Linux, in a container, or against a networked Postgres; the SBD-1 reproduction holds
  the embedded database at a gate.
- `detectCrossTurnCard` (unchanged by the lane) and the security-code redaction beyond their
  appearance in the fuzzed texts.
- Whether mutation H1C4-d is killed by a test outside `tests/unit/contact`.
- The mutation "`counted` without its `finally`" in `capture_work.ts` (my edit did not apply; that
  code is not part of this lane).
- A two-brain run with real processes for SCR-1: the reproduction holds one taker at a gate inside
  one process, on macOS.

## Reviewer's working files (not in the repository)

`/private/tmp/claude-501/-Users-bobbymeher-Documents-gandalf/b28a7bbe-564f-44e1-ac77-b03eafe85386/scratchpad/review-sweepc/poc/`:
`fuzz.ts`, `fuzz_spaced.ts`, `old.ts`, `cost.ts`, `cost4.ts`, `glued.ts`, `nw.ts`,
`zz_review_sbd1_http.test.ts`, `zz_review_sbd1_edges.test.ts`, `zz_review_sbd2_race.test.ts`.
The scratchpad is cleared by a reboot; copy them into `stages/07_review/output/poc/` if they
should be kept.

---

## Re-check of fix round 1 (2026-11-21)

Commit `998f922` on top of the review commit `3f77352`. Checked in a fresh real copy of the lane
(`.git` left out). The lane was not changed apart from this section. Layer: tested in simulation.

### Verdict for the lane: APPROVED for the gate

Every finding ruled into this round is closed. Nothing new of substance was introduced. One
record is still stale (`docs/limitations.md`, see SCR-2) and must be brought up to date when the
gate record is written.

### Status per finding

| Finding | Status | Evidence |
|---|---|---|
| SCR-1 (Medium) | **closed** | New sentence has no unconditional branch. Source, pinned constant and runbook quote are word for word the same (script below). Mutations SCR1-a ("or this refusal repeats" put back) and SCR1-b (host dropped) are killed: 6 and 4 tests. |
| SCR-2 (Low) | **closed for the runbook; `docs/limitations.md` still open** | Runbook steps 4 and 5 now state the fixes with date, layer and proving command. `docs/limitations.md` is unchanged in this commit and still lists N1, SBD-1, SBD-2, SBD-3, SAC-3 and H1C-4 as not fixed. |
| SCR-3 (Low) | **closed** | Three multi-digit shapes added. Mutation N1-g now fails 9 tests in the linear test, by count. |
| SCR-4 (Low) | **closed** | `greeting_events.ts` with try/catch/finally; `live_calls.ts` is 393 lines. Former survivors SBD1-b and SBD1-d are killed (3 and 2 tests). |
| SCR-5 (Low) | **closed** | `Object.hasOwn` before the read. Mutation SCR5-a (check removed) is killed. No result changes (below). |
| SCR-6 (Low) | **not in this lane, by ruling** | Stays registered for its own task. |
| SCR-7 (Info) | **unchanged** | The `findCardSpans` comment still says "without scanning any group more than once per length". Wording only. |
| SCR-8 (Info) | **closed** | Three cases with table words in capitals. Mutation H1C4-d is killed (3 tests). |
| SCR-9 (Info) | **unchanged** | A note for the merge: keep the 23 session-log lines of `d288e6c`. |

### SCR-1: the new sentence

> If pid N on this host [or: on host H] is not a brain, check that no brain is starting on this
> spool directory, then remove the files named brain.lock.*.break* from the spool directory.

- **Safe.** Removal is advised once, behind two conditions: the named pid is not a brain, and no
  brain is starting. In the operator scenario of my reproduction (brain A stalled inside its
  take-over, brain B refused `starting`) pid N is a brain, so the sentence gives no licence to
  remove anything. The runbook now says so in words ("A refusal that repeats is no reason by
  itself to remove anything").
- **Unambiguous.** It names where the pid lives, so on another host the operator knows where to
  look. It ends exactly as the `breaker_files` line does.
- **The protocol itself is unchanged.** `poc/zz_review_sbd2_race.test.ts` still shows that
  removing a live breaker's file gives two holders. That is now against the printed advice, not
  following it. The safety rests on the operator doing the check; no code enforces it.
- **Three places.** `poc/three_places.ts` builds the line from the source and compares:
  `source === pinned constant: true`, `runbook (this host) === source: true`,
  `runbook (other host) === source: true`.

### SCR-4: the extraction changed no behaviour of `start()` beyond what is stated

- **Socket reproduction** (`poc/zz_review_sbd1_http.test.ts`): passes on the new code. With the
  close taken out of `greeting_events.ts` it fails as before (`busy: true`).
- **Double close, close after a full read, `throw` into the events, close before the first
  `next()`** (`poc/zz_review_sbd1_edges.test.ts`): same results as on the first commit; no
  unhandled rejection.
- **Order and callback.** `onClosed` does `release()` then stamps `lastActivityMs`, as the old
  `finally` did. Mutation LC-a (`release()` removed from the callback) fails 5 tests in
  `brain_calls`.
- **The admitted widening.** A `return` that throws at once (not a rejected promise) is now
  swallowed and `onClosed` still runs. Before, it would have skipped `release()` and left the turn
  lock held. The new behaviour is the safer one, and it is pinned. The real greeting is an async
  generator, whose `return` never throws at once.
- **`onClosed` that throws** replaces the outcome, as a throwing `release()` did before. Same as
  the old code.

### SCR-5: no redaction or claims-guard result can change

- The only change is that an inherited name is no longer taken for a table entry. For an own key
  the read is the same.
- Old tree against new tree, `findSpelledNumbers` on 209,712 word sequences (number words mixed
  with "constructor", "Constructor", "toString", "valueOf", "hasownproperty"; three separators):
  0 differences.
- The first-round comparison ("constructor" against a nonsense word of the same length), on the
  new tree: 188,594 sequences, 0 differences.
- `number_words.ts` is not used by the card redaction. `tests/unit/safety/` has 0 changed lines
  against `fba2d3c` and is green.

### Mutations re-run

| Id | Mutation | Result |
|---|---|---|
| N1-g | `windowEnd` keeps scanning past the length | killed (9), was a survivor |
| SBD1-a | the greeting's close removed | killed (6) |
| SBD1-b | `onClosed` before the close | killed (3), was a survivor |
| SBD1-c | close not awaited | killed (5) |
| SBD1-d | a failed close skips `onClosed` | killed (2), was a survivor |
| SBD1-e | `onClosed` called twice | killed (7) |
| SBD1-f | `greeting.return!(...)` in place of `?.` | **survived**: equivalent (the TypeError is caught and `onClosed` still runs; the "no way to close it" test passes either way) |
| LC-a | the callback does not release the lock | killed (5) |
| H1C4-d | lower-casing dropped | killed (3), was a survivor |
| SCR5-a | `Object.hasOwn` removed | killed (1) |
| SCR1-a | "or this refusal repeats" put back | killed (6) |
| SCR1-b | host dropped from the sentence | killed (4) |

12 mutations: 11 killed, 1 equivalent survivor. All four survivors of the first round are killed.

### Gates in the copy

- `pnpm lint`: 1,004 files checked, no fixes. `pnpm typecheck`: clean. `pnpm boundaries`: ok.
- Focused tests: 56 files, 2,021 tests, all pass (the first round's list, plus
  `tests/unit/number_words`, less `sweep_a_r1_reason_closed_set.test.ts`, which this round does
  not touch).
- No new test reads a clock or sleeps for an amount of time.

### Anything new

- Nothing that blocks. `greetingEvents` is imported only by `live_calls.ts`.
- SBD1-f above is an equivalent mutant, not a gap.

### What remains registered

1. **`docs/limitations.md`** still lists N1, SBD-1, SBD-2, SBD-3, SAC-3 and H1C-4 as open (lines
   822 to 841, 1092, 1107, 1144, 1206 to 1212, 1253, 1269 to 1271), and line 841 still says the
   number-word classifier "is not affected". Update at the gate, dated, layer "tested in
   simulation", with the proving commands.
2. **SCR-6:** a digit word glued to digits is not read as a digit (`card four111 1111 1111 1111`
   stays). Pre-existing, same in old and new; ruled to its own three-role task.
3. **SCR-1's residue:** removing a live breaker's file still gives two holders; only the operator's
   check prevents it. No code enforces it.
4. **SCR-7:** the `findCardSpans` comment wording; the constant-factor cost on runs with no card
   (about 112 reads per group against 20); quadratic only for empty-digit groups, which the public
   function never builds; no check stops `src/` importing the reference copy under `tests/`.
5. **SCR-9:** the merge must keep the session-log lines of `d288e6c`.
6. **Not checked in either round:** the whole suite, `pnpm check`, the PostgreSQL proofs, e2e,
   Linux, containers, a networked Postgres, a two-process run of the lock.
