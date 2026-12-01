# D137-REDEEP security review (fresh reviewer, wrote none of it)

Lane `lane/d137-redeep`, commits 2eccbd1a (REDs), 5b7bad00 (digitNormalForm), 911477a5 (fix).
Probes: `/private/tmp/claude-501/d137r-review/probe/p1.ts`, `p2.ts`, `p3.ts` (73 probes; old-vs-new via
`src/services/old_tool_invocations.ts` = 5b7bad00's version). Mutants: `/private/tmp/claude-501/d137r-review/mut/`.

## Verdict: FIX FIRST (a text-corruption regression, not a card leak)

Invariant 6 holds on every changed path for the D-137 classes: invisible separators, Cf, Mn, Me, VS, tags,
Hangul fillers, NEL, NUL, lone surrogates, and mixed or math digit scripts are all redacted and counted.
Fail-closed is wired, but unreachable from these callers because every caller passes a string.

## F1 (fix first, NEW): storing the normal form strips letters' combining marks from stored text
`src/domain/safety/digit_normal_form.ts:59` removes every Mn/Me and default-ignorable character everywhere,
not only near digits. `withoutCards` (`src/services/website/submissions.ts:53`), `cleanText`
(`src/services/resale/common.ts:54`, including published listing title and body), `redactedCapture`
(`src/services/spool_capture.ts:48`, caller_name) and `redactString` (`src/services/tool_invocations.ts:27`;
registry args are what the tool executes on) now store:
- "मेरा नाम शर्मा है" -> "मरा नाम शरमा ह" ("my" becomes "dead")
- "مُحَمَّد" -> "محمد"; "שָׁלוֹם" -> "שלום"; "สวัสดีครับ" -> "สวสดครบ"; "मकान नं. ४२" -> "मकान न. 42"
- "❤️" -> "❤" (VS16); web/resale/spool also lose ZWJ: "👨‍👩‍👧" -> "👨👩👧" (tool args already lost ZWJ before)
Old code kept these, except NFKC and ZWJ on the tool-args path.
Suggested fix: remove these characters only next to a digit (or within a digit run's gap), or keep the
original when removing them changes no digit adjacency. Check stays the same, text stays intact.

## Named limits (pre-existing, also present at 5b7bad00)
- L1 `redactDeep` treats each string alone: `{a:"4111 1111",b:"1111 1111"}` and `["4111","1111","1111","1111"]` survive.
- L2 object keys and JSON numbers are stored as given, BEFORE schema validation (`src/tools/registry.ts:219-226`):
  `{"4111111111111111":"x"}`, `{n:4111111111111111}` reach `tool_invocations.args`.
- L3 visible or blank non-invisible separators: U+2800 (Braille blank, renders as a space), U+E000 (private use),
  U+0378 (unassigned), U+0903 (Mc), "_", "·" between groups: not redacted.
- L4 computer-use `CARD_DIGITS` (`src/domain/computer_use/policy.ts:37`) allows only `[\s-]` and does not NFKC:
  U+2010, ".", "/", U+2800, superscript, circled digits and digit words give `needs_approval`, not `card_digits`.
- L5 WHOLE_UUID is now tested on the normal form: "4111​1111-1111-1111-1111-111111111111" was 1, now 0.
  This is no new capability, because the plain UUID shape was already exempt.
- Depth over 32 becomes null (fails closed). 1 MB strings take about 120 ms; linear.

## Audit count
`card_redacted` counts = spans + security codes. Probes: one card 1, two cards 2, card + cvv 2, CGJ card old 0 -> new 1.

## Tests and mutants
Run 1 (baseline, under the lock): 152/152 passed.
Run 2 used one combined run of 4 mutants, each tied to its own tests. All were killed (127 failed):
- M1: resale `cleanText` set back to `redactCardNumbers(text)`. Killed.
- M2: spool `redactCardNumbers(kept)`. Killed.
- M3: computer-use `CARD_DIGITS` run on the raw text. Killed.
- M4: `redactString` keeps the original text while still counting (`redactions > 1 ? text : value`).
  Killed by the redactDeep, stored-row and registry tests.
Not covered by any test: F1 (no test feeds non-digit text with combining marks or emoji).
The fail-closed branch of `redactCardsInNormalForm` is unreachable from the current callers.
Two of the four allowed runs were used.
