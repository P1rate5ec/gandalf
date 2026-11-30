# Security review, lane `d10-a` (D-109: FL-98 inbound screen; a complete phone not mixed with other digits), 2026-11-29

Reviewer: a fresh Opus subagent that wrote none of the code or tests (invariant 10). At `39adbad`; probes and mutants in copies of the lane
and of `main`, deleted. Standard test cards and 555 numbers only.

**Verdict: merge after fixes; not as it stands.** The inbound-storage half (FL-98) and the STOP reading are sound; the phone rule lets real
test cards through to the model, the call transcripts and the provider guard where `main` removes them (invariant 6).

## Findings

- **D-1 blocker** `src/domain/safety/complete_phone.ts:73-84` (used by `redact_card_numbers.ts:106-110`, `:268-274`, `card_stream.ts:434-457`).
  After phone words a run that begins with a valid North American phone shape is cut there, so a card whose first ten digits look like a
  phone survives. `main` redacts and the lane keeps, e.g. `my number is 424 242 4242 424242`, `the number is 555 555 5555 554444`,
  `call me at 378 282 2463 10005`, `+1 424 242 4242 424242`, digit words and full-width digits, `... exp 12/27`. Across turns
  `["my number is 424 242 4242", "424242"]` is caught on `main` by `detectCrossTurnCard`, `CardScreen` and `guardCallerCardTexts`, by none on the
  lane; three turns leak in `CardScreen`. End to end through POST /v1/text/messages the model received the card verbatim on the lane.
- **D-2 should-fix** `complete_phone.ts:78-80`: quadratic (re-tests `CARD_WORDS` over the whole text and `PHONE_LEAD` over the prefix per run):
  200K characters take 8.0 s on the lane, 28 ms on `main`. Inbound bodies may be up to 100K.
- **D-3 should-fix** `inbound_messages.ts:118-122,146` with `owner_consent.ts:189`: the stored body (screened, NFKC) can exceed the bound while
  the stored classification came from the raw body: the engine holds the follow-up and `clearUncertainStop` refuses (`not_allowed`). Fails
  closed, but only an opt-in lifts it.
- **D-4 nit** `inboundReading` falls back to the text for an unknown recorded string (unreachable: a check constraint).

Sound: the recorded reading only adds a hold; a non-string classification spoils the event list; no new log holds digits; the audit row holds
channel and classification only; a card across the cut leaves no part behind.

## Mutants (lane's four files plus `card_short_answers`, `number_not_kept`)

Killed: M1 no screen; M2 screen after the cut; M3, M3b, M3d the recorded reading ignored; M5 phone words not required; M6 card words not
checked; M7 the North American check dropped; M8 `splitCardAcross` ignores the phone; M10 single-text split disabled.
**Survived:** M3c (`claim_attribution` ignores the recorded reading), M4 (`complete_phone` accepts 13+ digits), M6b (the trail ignores
`aboutCard`), M9 (the trail keeps live pieces after a phone), M11 (ASCII-only check dropped).

## Not checked

Area codes starting with 37 (no network); how real transcribers group spoken card digits; `tests/postgres`; the whole suite.

## Coordinator's rulings (orch-gandalf, 2026-11-29; fix round 1 of 2)

- **D-1, the rule changes (invariant 6 wins):** a complete phone is atomic. A card window may hold the whole phone, starting at its first
  digit (or right after its `1` / `+cc` group), or none of it. Any window of 13 to 19 digits that starts there and that `main` would redact
  (card-shaped, Luhn) is redacted, in one text, across turns (`splitCardAcross`, `detectCrossTurnCard`) and in the live trail (`CardScreen`,
  three turns included). What the rule still refuses: a window that starts inside a phone or takes only part of it. Lane tests that expect a
  phone kept where the window from its first digit is card-shaped are changed by the test author to expect redaction. The N1 property's
  model gets the same rule.
- **D-2:** linear again: card words once per text, phone words only in a bounded look-back before the run; a test pins 200K characters
  under a time bound measured against `main`.
- **D-3:** the stored classification is the stricter of the raw reading and the engine's reading of the stored body (the over-long check
  included), so what the database says matches what the engine holds and the owner can clear it.
- **D-4:** no change.
- **Mutants:** M3c, M4, M6b get tests that kill them; M9, M11 are named as low impact.
