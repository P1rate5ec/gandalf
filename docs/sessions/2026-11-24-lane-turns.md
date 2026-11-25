# Lane `turns`, 2026-11-24: the call behaves like a call

Branch `lane/f-turns` from `e049ce2`. Builder: Opus. No push, no merge, no vendor call, no key, no
`.env` file. Everything below is observed with a scripted model, PGlite, a fake page and a fake
transport. No microphone, no real model, no browser and no real voice was used in this lane.

## What was built, with its proving command

Every command is `node_modules/.bin/vitest run <files> --maxWorkers=1`.

| Item | What is now true | Files that prove it |
|---|---|---|
| 1, BR-1 | An input with `interrupt: true`, or an interrupted report of the running turn, aborts the model request, frees the lock and is answered; a stream the transport closes does the same. The sent sentences stay the turn's text. A cut hang-up or transfer is undone. A caller who leaves unanswered gets a follow-up task | `tests/integration/http/brain_barge_in.test.ts` (red 4 of 6 before) |
| 1, BR-3, BR-5 | `/spoken` and `/transfer-result` are taken for the same 60 s after `/end` as `/input`; a turn nobody reported carries `metrics.heard: unconfirmed` and shows "not confirmed heard" | `tests/integration/http/brain_late_reports.test.ts` (red 4 of 5 on 9b78f9f) |
| 1, phone | The voice is held at the first sound (audio clock suspended), the words heard go with the new words, new words do not wait for the old turn; a noise or a backchannel lets the voice go on; hanging up reports the prefix; a page that leaves gives the brain's stream up | `tests/unit/http/phone_script.test.ts` (red 8 of 13), `tests/integration/http/phone` |
| 2 | L-17 closing lines by code, L-20 number before a promise, L-16 hand-off, L-18 no task for a wrong number | `tests/unit/receptionist/call_endings.test.ts` (red 11 of 15), `tests/unit/speech/caller_language.test.ts` |
| 3 | A fill-in line before the model round that follows a silent tool round; once a turn, never the same twice in a row, never before a read-back, no answer in itself | `tests/unit/receptionist/acknowledgement.test.ts` |
| 4 | A backchannel over a read-back asks no model, confirms nothing, closes nothing, and the read-back is said again (twice, then the keypad); a yes to one not fully heard never commits | `tests/unit/receptionist/backchannel_flow.test.ts`, `tests/unit/confirmation/backchannel.test.ts` |
| 5 | `expect` on `turn_end`; the test phone waits 1.6 s (digits), 1.8 s (spelled), 1.5 s (address), 1.0 s (name), 0.7 s otherwise | `tests/unit/receptionist/expect.test.ts`, `tests/unit/http/phone_script.test.ts`, `tests/unit/voice_loop/wire.test.ts` |
| 6 | `renderForSpeech` (`src/domain/speech`), applied in the test phone's `POST /api/speak` only; 4,000 amounts, all 720 times and 500 phone numbers read back as themselves | `tests/unit/speech/render.test.ts`, `tests/integration/http/phone/phone_app.test.ts` |
| 7 | The fallback asks plainly first; keypad wording only after an unclear answer | `tests/unit/receptionist/register.test.ts` |

## Regression, in copies of the branch

- 40 files of the receptionist, tools, security, contracts, e2e and config: 440 of 441. The one
  failure (`w1_spend_caps_entry`, an abandoned greeting disclosed twice) was a defect of BR-1 here; it
  is fixed and that file passes.
- The other 81 files of `tests/unit/receptionist` and `tests/unit/voice_loop`, on the fixed code: 930 of 930.
- The brain, phone and text HTTP files, the regression probes and the voice-loop HTTP files: 662 passed,
  1 failed (`brain_client_http`, which pinned BR-3's old 404s; changed and passing).
- A wider run was stopped by its builder after 12 files (load): only `nothing_left_hanging`, which fails
  the same way on the base, had failed. The whole suite was not run, by rule.
- `voice_loop_limits_cli` ("it passes: 70 calls") failed once in an early run under load 130+ and passes
  alone on the final code (168 s); its early failure was not examined further.

## Settings

- `voice.acknowledgements` (business file; default none, so the feature is off): short approved lines.
- `voice.acknowledgement_delay_ms` (default 0, at most 5000).
- `locale.languages` (existing) now decides L-16 and the prompt's language line.
- `testdrive/business.yaml` sets three lines, so `pnpm testdrive` has them. `config/business/business.yaml`
  stays empty.
- Request field `interrupt` on `POST /v1/calls/:id/input`; `turn_end.expect` on every turn.
- No environment variable, no migration, no package.

## Rulings made here

1. Only the fill-in line's *presence* is per configuration. With none approved, none is said.
2. The fill-in line is told to the model as words the server spoke for the last tool, not as model
   text, so the provider's reasoning blocks still replay (with a delay above 0 they may not, for that
   turn: the request was already sent).
3. "yeah" and "sure" are answers, not backchannels. "okay", "right", "mm-hm" and the like are. An
   "okay" to a read-back played to its end is an answer, as before.
4. A backchannel over the closing question, with the content heard, re-asks; a yes there commits as
   before (R2-W2-A1).
5. L-16 asks for the keypad at once when there is no caller ID: the spoken number could not be
   trusted. This is the one keypad wording that does not wait for an unclear answer. The number is
   stored unverified.
6. L-18: the model's `wrong_number` or `spam` label counts only for a short, quiet call; any later
   caller words undo it.
7. "$" is said "dollars" (only US and Canadian dollars are written with it here). lane/speech was not
   merged (reviewed, not approved); only its number-word idea was taken, cut down.
8. `turn_end.expect` absent on the wire reads as `open` in the harness's client.
9. The heard prefix on the phone is an estimate: words weighted by length, digits more, the last word
   of a sentence only once its sound ended. It errs short, so a read-back is re-asked, not confirmed.

## Older tests changed, and why

- `brain_client_http.test.ts` (voice loop): a late report and transfer result were 404; BR-3 takes them.
- `brain_spoken_end_sweep.test.ts`: a report after the end was 404 and wrote nothing; BR-3 makes it 204.
- `public_tools_calls.test.ts`: `end_call` now returns its closing line (L-17).
- `voice_loop/wire.test.ts`, `voice_loop/robot_stub.ts`: `turn_end` carries `expect` (item 5).
- `failures.test.ts`, `fallback_mode.test.ts`, `confirmation_flow_gate.test.ts`: reworded lines (item 7).
- `phone_app.test.ts`: assertions and a test added; none removed.

## What does not work, or is not known

- Never run with a real microphone, browser, voice or model in this lane. Echo of the page's own voice
  into the microphone (no headset) will stop the voice; it then resumes if nothing was recognised.
- The owner voice app (`src/owner/http/app.ts`) does not call `renderForSpeech`; nor does any carrier.
- L-16 is narrow on purpose: other Latin-script languages reach the model, told to speak only the
  configured ones. A caller in another language who also says one English word goes to the model.
- `limit_close`, the "did not go through" line and the offer lines still promise a follow-up with no
  number on the call (L-20's residue).
- An emergency script cut off by the caller is not read again unless they describe danger again.
- The red run of items 3 and 4 is recorded as a whole (13 of 20 failed on the commit before); item 7
  failed 3 of 3 on the commit before it (eb6b7ea). Items 5 and 6 were written with their code and
  their red was not observed separately.
- `tests/unit/receptionist/nothing_left_hanging.test.ts` fails 3 of 5 on this branch and equally on its
  base `e049ce2` (run on an untouched copy of the base).
