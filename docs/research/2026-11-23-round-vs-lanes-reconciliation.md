# Reconciliation: the 2026-11-22 production round vs the lanes (2026-11-23)

Investigation of 2026-11-23, by a read-only explorer agent for the coordinator; committed as the
reconciliation record. Base commits: merge-base(main, w3/policy)=`1f89b89`;
merge-base(main, lane/speech)=`28d39c6`. Neither lane contains the round (`4017ed5`).

## 1. D-081 on main — mechanism

Scope: three public tools plus one new shared helper (src/tools/public/pass_to_team.ts).

- `cancel_appointment` (src/tools/public/cancel_appointment.ts:16-28), `reschedule_appointment`
  (src/tools/public/reschedule_appointment.ts:19-31), `get_my_appointments`
  (src/tools/public/get_my_appointments.ts:6-17) all delegate to `passAppointmentToTeam(ctx,
  title)`. Cancel/reschedule still take `appointment_id` (and `new_starts_at`), zod-described
  "Ignored"; listing takes no args.
- One owner task (pass_to_team.ts:20-26): `upsertTaskForCall`, kind `appointment_change_notice`,
  fixed title, body "A caller asked about an appointment. Caller ID was not treated as authority.
  Nothing was listed, moved or cancelled.", `match: "kind_and_title"` (a repeat updates the same
  row even after the owner closed it), actor `receptionist`. The only audit row is `task_created`
  (src/services/tasks.ts:92-100) — no `appointment_change_requested` row.
- Spoken: one fixed line `PASSED_TO_TEAM` = "I'll ask the team to take care of that and follow up
  with you." (pass_to_team.ts:10-11). Returned `data` is guidance text, no appointment data.
  Nothing is read, listed, moved or cancelled; the old propose flows were deleted (reschedule
  114→31 lines).
- Owner-task handling: `upsertTaskForCall` (src/services/tasks.ts:39-103) inserts the row +
  audit in one transaction under `lockCall`; surfaced via the inspection service and the admin
  app. No code acts on it — it is a human task on the owner desk.
- Leftover: the old caller-ID-scoped services (`listUpcomingForCaller`, `rescheduleAppointment`,
  `cancelAppointment`) still exist in src/services/appointment_changes.ts:55-302 with only test
  callers; `scheduling.self_service_changes` still defaults to `caller_id_match`
  (src/config/business.ts:152).

## 2. w3/policy's T4-1 closure — mechanism; compatibility

Commits `81e1214` (frozen RED) → `6d9be75` (feat) → `13fc66d` (Low fixes); security review
`e9fe722` (T4-1 closed on the call, APPROVED WITH FIXES); Low-fixes check `3d3571f` INCOMPLETE
(11/18 mutants; N1-N5).

- The three tools (var/wt/w3/src/tools/public/*.ts) take **no arguments** (`z.strictObject({})`)
  and call `recordChangeRequest` (var/wt/w3/src/services/appointment_changes.ts:71-97): one
  transaction under the call lock; one task, kind `appointment_change_notice`, body = owner-only
  caller-ID sentence + "Nothing was changed or disclosed on the call…"; `match:
  "open_kind_and_title"` (a repeat after the owner closed the task opens a **new** one). One
  `appointment_change_requested {change}` audit row.
- Line: `tier3Line` picks SL-2/SL-3/SL-4 from OUTCOME, with repeat variants. Registry (task 3b):
  every tier-3 outcome is reduced to `{status:"ok", code:"owner_task", data:{task_id},
  speak∈TIER3_LINES}`; a claimed `task_id` is validated as an open task of this call.
- **Compatibility: same goal, incompatible mechanisms.** A mixed resolution misbehaves: main's
  tool result carries no `task_id`, so `reduceTier3` would file a **second** fallback task
  (double-filing); main's line is not in `TIER3_LINES`, so the spoken line would be replaced
  (contradictory fixed lines); audit trails differ; repeat-after-close lifecycle differs
  (`kind_and_title` vs `open_kind_and_title`); tool schemas differ (ignored args vs refused
  args). Collision files: the three tool files, main-only `pass_to_team.ts` (orphan if w3 wins),
  and the test/scenario files that pin each wording.

## 3. D-082 on main vs lane/speech

D-082 (src/domain/safety/card_stream.ts + wiring) joins **all caller digit material across the
whole call**: keypad DTMF, spoken digit words, glued forms ("four1111"), across separators and
fillers. `CardDigitTrail` keeps ≤18 live digits; any Luhn-valid 13-19 window "burns" every
contributing input (runs become `CARD_REDACTION_MARK`). Applied twice: at input time (before
storage and any model line; burned inputs rewrite transcript/history/stored rows; saved callback
digits withdrawn) and again on the messages about to be sent to the model
(provider_card_guard.ts). The older path is **kept**, not replaced: `redact_card_numbers.ts`
unchanged, still runs first; `cross_turn_card.ts` stays.

lane/speech's connection: SCR-6 (Low) — the redactor not reading a glued digit word — is now
closed on the caller→storage and caller→model paths by D-082. But the lane's actual work is the
**opposite direction**: a pure, not-yet-wired TTS rendering layer (src/domain/speech/*, additive,
zero deletions vs main). Verdict: the lane is **not redundant** — D-082 never touches model→TTS
rendering (SPR-32's role) or times/money speech — and **not superseded**. Re-verify: the lane
branched before sweep C; the merge brings the new redactor; the layer's mirror was verified
against the old redactor, so re-run the re-check's open items 1-2 on the merged tree.

## 4. Textual merges (`git merge-tree --write-tree`)

- **main → w3/policy**: 18 content conflicts + 1 modify/delete (src/tools/public/*; evals and
  e2e fixtures; tests incl. w2_15r_lost_move.test.ts modify/delete — w3 deleted it, main rewrote
  it; security/regression/unit suites; docs/architecture.md; knowledge/decisions.md;
  scripts/import_boundaries/direct.ts; .gitleaksignore).
- **main → lane/speech**: **zero conflicts** (purely additive lane).

## 5. Ruling

| Lane | Keep | Drop / discard | Re-verify after merging k1/kernel |
|---|---|---|---|
| w3/policy | The whole task-3a/3b mechanism (no-arg tools; `recordChangeRequest` with owner-only caller-ID sentence, `open_kind_and_title`, `appointment_change_requested` audit; registry reduction; SL-2/3/4 + variants; kept-services boundary rule; N1-N5 carried items). Resolve every conflicted file **to the w3 side**. | Main's D-081 mechanism in the conflicted files (superseded — main's own decisions.md calls it "the call-path form" of the lane's larger version); `pass_to_team.ts` (orphan); main's rewritten w2_15r_lost_move.test.ts (take w3's deletion; port the round's one new pin into w3 form). Mark D-081 superseded by the lane's form. | Resolution compile + full suite; extra-args calls become refused-call fallback tasks; spoken-line wording is Bobby's call between D-075's SL table and D-081's landed line (recommend D-075); finish the INCOMPLETE Low-fixes check (mutants V12-V18, V01-V03 re-run) **before** task 5a; N1 for Bobby. |
| lane/speech | Everything (additive; covers the TTS-rendering role D-082 does not). | Nothing. SCR-6 itself is closed by D-082 on input/model paths; note that in the lane's docs. | `card_grammar.ts` vs the merged (sweep-C) redactor: exact-span + drift checks (re-check items 1-2); re-run protected_runs tests; SPR-32's fix must mirror `CODE_AFTER/BEFORE_LABEL` from the **current** redactor; then the owed SPR-31/SPR-32 fix round 2 (last allowed) on the merged base. |

Merge order: **k1/kernel → lane/speech first** (clean tree; puts the last allowed fix round on a
current base), **then k1/kernel → w3/policy** (the only fragile merge; resolve to the w3 side,
then the Low-fixes completion and tasks 5a-10 on the merged base). Merge back to main in the same
order, each behind a recorded gate. Principal risks: double-filing/contradictory lines if any of
the three tool conflicts is resolved middle-of-the-road; the w2_15r modify/delete silently
re-adding a superseded test; the speech grammar mirror drifting against the sweep-C redactor.
