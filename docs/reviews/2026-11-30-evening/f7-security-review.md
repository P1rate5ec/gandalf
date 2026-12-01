# F-7 security review: caller price offers (invariant 4, D-145)

Reviewer: fresh, independent; wrote none of F-7. Review only: nothing in any worktree was edited or committed.
Target: `lane/td-fix-f7` at 08e064a6, reviewed from an archive copy at `/private/tmp/claude-501/f7-review` (node_modules symlinked).
Date: 2026-11-30.

## Verdict: FIX FIRST (narrow)

The money core holds in every probe. Under `owner_required` and with no policy, the domain never produces a counter price. No accept goes below the floor. A figure from the business file (list, subtotal, quote) is never taken as the caller's offer. Each haggle leaves exactly one open `offer_review` item, even after five offers.

Three gaps should be fixed before this is called done. All three are cheap:
- **F1:** the model can invent `claimed_conditions` and `quantity` and so turn an owner decision into a spoken "Proposed agreement".
- **F3:** the guard is asymmetric. After `owner_decides` it does not block "Done." or "We're all set.", although it blocks both after a proposal.
- **F4:** the `amount_over_limit` and `offer_not_stated_by_caller` refusals set no ledger flag, so "Deal." passes right after the offer was passed to the owner.

F2, F5, F6 and the usability gap can stand as named limits, but only if their FL entries are widened as stated below.

## Findings

### F1 (Medium, fix): conditions and quantity from the model are not tied to the caller
- **Where:** `src/tools/public/evaluate_offer.ts:23` and `:102` pass `claimed_conditions` through unchecked. `src/domain/pricing/negotiation_terms.ts:117` applies them as concessions. S-1 checks only the price.
- **Probe p2 S9 (owner_required, cedar list $18.95, target $18.01):**
  - The caller says "How about $17.50 each for ten?" With no conditions, the result is `owner_decides`.
  - Same line, but the model adds `["pickup","pay_in_full"]`, which the caller never said. The result is `proposed_agreement`. The receptionist speaks "Proposed agreement: 10 Cedar Deck Board at $17.50 each ... Conditions: pickup, pay_in_full". The owner's task reads "A proposed agreement within policy ... Conditions the caller claimed: pickup, pay_in_full".
  - The caller says ten at $17.75. The model sends quantity 20, which triggers the quantity break. The result is a proposed agreement for 20 at $17.75.
- **Under auto_within_policy (p2 S12):** invented conditions lower the counter ladder. Round 3 is $17.44, against a target of $18.01 without them. It never goes below the floor ($16.68).
- **Fix direction:**
  - A condition counts only if the caller's text names it. Same idea as S-1: keep a caller-terms ledger class.
  - A quantity counts only if the caller said it.
  - Otherwise, the task text must say the model supplied them, and no `proposed_agreement` may be spoken.

### F2 (Medium, name it): tool-backed amounts are not bound to a quantity or product
- **Where:** `src/domain/safety/spoken_claims_guard.ts:312` lets any amount found in any earlier tool result through.
- **Probe p2 S11:** `get_product_quote(cedar, 10)` returns a subtotal of $189.50. After the caller asks about twenty, and even after `owner_decides`, the guard passes:
  - "I can let the twenty go for $189.50."
  - "I could meet you at $189.50 for all of them."
  - "Tell you what, the whole order for $189.50."
- That is a spoken counter of $9.48 per board, well below the floor. "let ... go" and "meet you" are not in `AGREEMENT_PHRASES`.
- This is the R-11a design and predates F-7, but it is exactly D-145's "no counter price said". FL-190 and FL-213 do not name it.

### F3 (Medium, fix): agreement and finality wording
- **Where:** `spoken_claims_guard.ts:413`, `proposal ? AGREEMENT_OR_FINALITY : AGREEMENT`.
- The `owner_decides` state, which is the stricter "nothing agreed" state, gets the narrower list. So "Done.", "We're all set." and "Consider it done." pass after `owner_decides`, although they are blocked after a proposal (p2 S1 against S2).
- **Passes in both states (p2 S1 and S2):**
  - "Consider it booked."
  - "Perfect, see you then."
  - "Okay, they're yours." and "It's yours."
  - "I'll put the order in at that price."
  - "That price is fine."
  - "We'll honour that."
  - "I'll lock that in."
  - "Confirmed." and "Settled."
  - "Absolutely."
  - "Great, I'll book the delivery."
  - "Okay, I'll send the invoice."
  - "Alright, I'll write it up at your price."
- **Passes after a proposal (figure now tool-backed):**
  - "Okay, $18.50 each it is."
  - "Consider it booked at $18.50 each."
  - "Locked in at $18.50 each."
  - "So that's $185.00 for the ten, booked."
- FL-213 names only "locked in", "settled" and "confirmed".
- **Fix:** use one list for both states (agreement plus finality). Add booked, yours, honour/honor, "it is", invoice, "ring it up", "write it up", "put the order in" and "fine", each with a test. Widen FL-213 to the rest.

### F4 (Low-Medium, fix): no flag on the refusal paths
- **Where:** `evaluate_offer.ts:106-113`. `amount_over_limit` returns before `:120`, so `notePriceLeftToOwner` never runs. The same holds for `offer_not_stated_by_caller` (`:89`).
- **Probe p3, over-limit ("$30,000,000 each"):** the tool says it passed the offer to the owner (task=1). Then "Deal." and "We can do that." both PASS.
- **Probe p2 S7b:** after the `offer_not_stated_by_caller` refusal, "Deal." and "Sure, it's a deal." both PASS.
- Before any `evaluate_offer` call, every closer without a figure passes (p2 S3). FL-190 names this.
- **Fix:** call `notePriceLeftToOwner` on the over-limit refusal and on the not-stated refusal.

### F5 (Low, name it): figures that are not the caller's offer still enter as "the offer"
- **The total path** (`evaluate_offer.ts:38-46`) accepts any unit price where unit x (a quantity the model chose) equals any money the caller said:
  - "my budget is about $100" became 10 x $10, and was spoken as "your offer of $10.00 each".
  - "Last time I paid $50 for delivery" became 5 x $10.
  - "I'll pay $150 for the ten boards" became 8 x $18.75, a spoken proposed agreement for 8.
- **The bare-figure cues** `then` and `per <word>` (`caller_bare_figures.ts:28`) read counts and times as prices. This contradicts the file's own "fail closed" claim (`:13`). Each of these became "your offer of $X each" (p1, p2 S6):
  - "Give me 10 then."
  - "Put me down for 12 then."
  - "Make it 40 then."
  - "We build about 12 per year."
  - "I usually use 3 per side."
  - "I'll call back in 10 then."
- Every one only reaches the owner. FL-213 names only "How about 30 for the posts".

### F6 (Low, name it): currency is dropped
- **Where:** `fact_ledger.ts:78` stores caller cents with no currency.
- "How about €17 each?", "17 US dollars each" and "17 pounds each" were each evaluated and spoken as "$17.00" on a CAD product. The owner task reads "1700 CAD minor units".
- "25 pesos" and "2000 rupees" are correctly not read, so the tool refuses them.

### Scaling (no finding)
- Read correctly:
  - "eighteen fifty": 1850
  - "1.5k": 150000
  - "a grand": 100000
  - "how about twenty-five hundred": 250000
  - "2,500": 250000
  - "1700 cents": $17
  - "fifteen bucks": 1500
- Not read, which fails closed: "Twenty-five hundred for the lot." and "a buck fifty each".
- Ambiguous: "one eighty-five each" reads as $1.85. It goes to the owner only.
- Input strings "17.999", "1.8e1" and "17,99" are rejected as `invalid_amount`.

### Usability (D-145 "becomes one pending owner item")
- p3: 13 of 22 natural haggles reached the owner as exactly one open item.
- 9 were refused as `offer_not_stated_by_caller`:
  - "Ten boards, could you do sixteen?"
  - "Would you go 16.50?"
  - "Meet me at 17?"
  - "I'd go to 17."
  - "Can you do better? Say 17?"
  - "Knock it down to 17 and you've got a deal."
  - "Is 16 okay?"
  - "Could you do it for 160 total?"
  - "I'll do 170 for the ten."
- The refusal's guidance makes the model ask "what are you offering?". The natural answers are also refused (p4), so the call loops: "Sixteen.", "16.", "Uh, sixteen fifty.", "I'll go sixteen.", "I'd say sixteen.", "Ten at sixteen.", "Sixteen for the ten.". Only "dollars", "each", "a board" or "my offer is" get out of the loop.
- **Fix direction:** add the triggers "could you do", "would you go", "go to", "meet me at", "say", "down to" and "I'll do". Treat a bare number as the answer when the receptionist's previous turn asked for a price.

## Mutants (3 runs of the 4 F-7 test files, under `lockf -k /tmp/gandalf-targeted.lock`)
MUTANT_RESULTS

## What I ran
- p1 (`/private/tmp/claude-501/f7-probes/p1_caller_figures.ts`, tsx): 56 caller lines through `FactLedger.addFromCallerText`. Exit 0; 10 differences from expected, reported above.
- p2 (`f7-review/probes/p2_tool_path.ts`): the real public registry, `evaluate_offer`, the negotiation service and PGlite, plus `guardSpokenClaims` on the call ledger, through `tests/integration/tools/harness.ts`. Covers owner_required, no policy and auto_within_policy, with 30 closers in each of 3 states plus the reuse cases. Exit 0. Output: `/private/tmp/claude-501/f7-probes/p2.out`.
- p3 (`f7-review/probes/p3_usability.ts`): 22 haggles, a five-offer repeat, business-file figures, over-limit, and odd input strings. Exit 0. Output: `p3.out`.
- p4 (`f7-review/probes/p4_answers.ts`): 13 answers to "what are you offering". Exit 0.
- In total, 70+ caller lines and 60+ receptionist lines.
VITEST_RUNS
