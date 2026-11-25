# Security review: lane/f-card (2e57c2c..0ca1e22) and lane/f-fixe (2e57c2c..635038a), 2026-11-25

Independent reviewer. Simulation only. Probes ran in the detached worktree `var/wt/f-sec`, clean again; no lane was changed.
"Observed" = run here. "Reasoned" = read only.

## Verdicts

| Branch | Verdict |
|---|---|
| A `lane/f-card` | **Merge with named limits** (integration only). Worse than the base only in S-3 and S-4. **N-1 is not fully closed** (S-1). No live call until S-1, S-2 and S-4 are dealt with |
| B `lane/f-fixe` | **Merge with named limits** (L-1 only) |

## A. Original findings

| Finding | State |
|---|---|
| N-1 | **Partly.** Closed for parts given one after the other. Open when a digit stands between the parts or ahead of the first: S-1 |
| N-2 | Open, registered (CD-1) |
| N-3 | Closed for keys after the last part; before the first or between: S-1 |
| N-4, N-5 | Closed (the author's cases rerun); carrier over brain turns: S-5 |
| N-16, 1.1 | Closed within CD-3, CD-4 (author's cases rerun) |

### High

**S-1. A completed card is still read back by code and saved as the confirmed phone.** Observed. "One moment" and the
misdial behave the same on the base (run); it is N-1 itself and no limit names it.
- `my card is 5425 2334 3010` (model saves it as the phone) / `one moment please` / `9903`. Code says "Your phone
  number is 5 4 2, 5 2 3, 3 4 3, 0 1 0"; key `1`: `raw 542523343010`, confirmed. With 4242...: the same, and all 16
  digits stay in the caller's turns.
- Keys `154252334301#` (one wrong key first) / `09903#`. Code says it can't take payment details, then reads 11 card
  digits back; `1` stores them confirmed.
- `my card is 5425 2334 3010` / key `2` ("no") / `9903`: no phone, but for five of six test cards 12 or 13 digits stay
  in `pending_actions` and `tool_invocations`, and later model requests hold 12.
- `... 3010` / `I have 2 cards` / `9903`: the trail is dropped; hanging up stores the 12 digits unverified.

Cause: "one", "2" or an answering key counts as a card digit; text may be redacted by a chance Luhn window, but `cards`
is empty, so nothing is withdrawn. Fix: search also without short answers, and from any digit of a keyed entry. And:
**whenever any window burns, close an open read-back whose phone holds 7 digits of the burned inputs, and ask again**
(cost: a repeated question).

**S-2. One 2,000-character message blocks the process for 15 to 40 s.** Older than the lane; observed on both.
Input: `"1" + 23 dots + "x"`, 80 times. `digitRuns` 15.6 s (base 16.3 s); a whole turn 30 s (base 40 s, loaded machine).
Site chat accepts 2,000 characters (`routes_chat.ts:24`) into the brain that carries live calls (reasoned, not run over
HTTP). Cause: the nested repeat in `GAP` (`digit_runs.ts`). With ``(?:[\s.,/\-!?]|\b(?:...)\b)*`` the turn took 0.1 s and
`tests/unit/card_stream` passed.

### Medium

**S-3. Regression: a card of an unlisted brand no longer withdraws the phone.** Observed. Fallback keys `13541234567#` /
`8911#` (published UATP number). Base: withdrawn and asked again. Lane: the payment line, then "was that a yes or a
no?", and `raw 13541234567` is stored. Fleet cards (Voyager 8699) likewise (reasoned). Fix: add the brands, or take an
exact whole-input Luhn join as a card.

**S-4 (CD-2). The registered rate is an average that hides whole area codes.** Observed, 3,000 to 4,000 random calls
each; per cent in which the phone is withdrawn (base in brackets, not run for every code):

| Area code | 4 keys | 6 | 8 | next turn "1425 Main Street, V6B 2K1" | phone and address in one sentence |
|---|---|---|---|---|---|
| 604, 613 (647, 587, 506 alike in the first four columns) | 9-10 | 26-27 | 41 | 34 (18-19) | 10 (0) |
| 416 (403, 437, 514 alike in the first four) | 0 | 10 | 10 | 9 (18) | 0 (0) |
| 905 (212, 778 alike in the first four) | 0 | 0 | 0 | 0 (20) | 0 (0) |

Cause: prefixes `50`, `56`-`58` and `6` take every length from 13 to 19, so each further digit is another one-in-ten
chance; runs of one input are joined across words.

Acceptable until D-101? **In simulation, yes; before a live caller, narrow it.** Confirmed numbers are kept and the caller
is asked again, but a withheld caller who hangs up is lost (invariant 7). Cheap: (1) those prefixes at 16 and 19 only,
unless the call is about a card; (2) no join across ordinary words unless it is. D-101 does not cure a chance match.

**S-5 (CD-8): reproduced.** The brain stores half a card and opens the read-back; the carrier's record goes through
`applyRecord`: contact `raw 542523343010`, unverified; with CA `+14012888888`; also in `call_turns`, `pending_actions`,
`tool_invocations`. It needs the brain lost between two parts. Acceptable as named.

**S-6 (CD-6): reproduced on the session, refuted through the brain for ordinary turns.**
- Overlapping inputs on the session: proposal opened after the card, then "yes": 12 digits **confirmed**. Read-back
  already open: not saved, but `call_turns` and the next model request hold 12.
- The brain runs one turn per call (`CallLock`: 409, or a wait after a cut, and a cut turn runs no tool):
  `brain_calls.test.ts` rerun, passed.
- `/end` while the turn runs, then a late input with the rest: the phone is withdrawn, but the read-back row keeps 12
  digits (observed on the session; `keepLate` takes no call lock, reasoned). The bundled carrier sends no late input.
  Fix: `persistTurn` masks when a card completed after the turn began.

### Low

- **S-7. Protections no test holds.** 17 mutations, 13 card files. Ten survive: no settle at the end; a failed
  withdrawal dropped; brand shape replaced by plain Luhn (the CD-2 protection); `MIN_SHAPED_WINDOW` 13; the own-line
  exemption; `forget` empty; `maskedTurns`; confirmed actions withdrawn too; `covers` ignoring `withdrawn_actions`;
  spoken entries unmasked. Seven go red: named ids, invocations, both verified guards, history arguments, record
  withdrawal, closing.
- **S-8.** The import cleans only **named** read-backs. Two tries to produce an unnamed one failed. Reasoned.
- **S-9.** `settleCardWithdrawals` shifts after its await; an input and `/end` at once, with two owed, can drop the
  second if it fails. Reasoned.
- **S-10 (CD-5), observed:** a callback task written before completion keeps 12 digits.

### The withdrawal itself

| Question | Answer |
|---|---|
| Leaks (log, audit, error, spool)? | None found. With updates of `pending_actions`, `tool_invocations` or `call_turns` made to fail: at most 3 digits in errors and causes, 3 in spool turns. Audit: tool name only |
| Skipped on failure? | Fails closed: "yes" and `1` fail; the end spools; after replay no table held digits (all three) |
| Raced? | S-6, S-9 |
| Deletes a confirmed phone of an earlier call, or another contact's? | No: both guards go red when removed; only the call's own contact, under its lock. Earlier verified and unverified numbers were kept |
| Abuse to erase data? | Own contact's unverified number only. A second call that saved a name and keyed a made-up card holding the first call's number changed nothing there |

## B. lane/f-fixe

**Leaving out the release module is sound.** Only `deliver.ts` imports `outbound_approval.ts` in its graph, and no
public server does (pinned); the loop and single pass call neither of its functions, `--approve` and `--waiting` do
(read).  The grants are the barrier and are unchanged.

**said_again** (pure-function probes, the lane's tests):
- `$500` then `$550`: said. "not Tuesday": said. After tools said `$500`, then `$550`, a model's stale `$500` is dropped:
  right.
- Not actually spoken: the set belongs to the turn. A cut turn says nothing more, the carrier mutes the rest of a turn
  after a barge-in, and the next turn starts empty. Later turn tested; barge-in reasoned.
- Safety words: an exact repeat of the emergency tool's sentence in the same turn is dropped; it was said once.

**L-1 (Low), observed.** Tool: `Please leave the building.` (an owner's script or topic answer); model: `Please leave the
building right away.` Dropped, urgency lost. The default script is not affected. Fix: the "soon" tail for the call-back
sentence only.

## Commands (`vitest run --maxWorkers=2`)

| What | Exit |
|---|---|
| the lane's four card files at `0ca1e22` | 0, 90 passed |
| own probes: a with measurements; b; c with `brain_calls.test.ts`; c on base `src` | 0 (19); 1 (one probe of mine invalid, 16 ran); 0 (16); 0 (6) |
| 13 card files unmutated; 17 mutations | 0, 138 passed; S-7 |
| `GAP` change: session probe; `tests/unit/card_stream` | 0; 0, 12 passed |
| f-fixe `call_endings`, `runtime_role`, `voice` | 0, 50 passed |

Not run: full suite, PostgreSQL, `pnpm check`, a real model or carrier, S-2 over HTTP.
