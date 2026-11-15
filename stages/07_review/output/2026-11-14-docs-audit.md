# Docs-versus-code audit: gandalf, branch k1/kernel, HEAD 35252fc


## Counts per section
- Section 1 (false or stale claims about code): 66 items (DOC-1 to DOC-64, DOC-69, DOC-70; ids 65 to 68 unused).
- Section 2 (commands): 6 items (DOC-71 to DOC-76), all scripts exist, flags accepted.
- Section 3 (decisions never logged): 33 items (DOC-77 to DOC-109). Wave 2 produced no entry; at least 16 rulings are marked "FOR BOBBY TO CHECK".
- Section 4 (limitations register): every entry walked; 20 stale or reworded entries plus 2 gaps (DOC-110: unregistered findings, wave 2 limitations never added).
- Section 5 (open questions): 8 items (DOC-111 to DOC-118).
- Section 6 (contradictions, dead references): 16 findings (DOC-119 to DOC-135; DOC-127 is only a non-finding note).
- Section 7: CLAUDE.md Commands proposal (below).
- Section 8 (stage contracts): all nine have all seven sections; 5 content defects.

## The 15 most misleading items
1. DOC-22: `limitations.md` (:5,:24,:232,:254) says `k1/kernel` is local, unmerged, unpushed. Both `main` and `k1/kernel` are at `35252fc` and pushed to origin.
2. DOC-42: `architecture.md:101-109` describes a `confirm_action` tool and "the model's bounded judgment". The tool is gone from `src/`; a separate reply judge plus code allow-list decides, keypad acts only on exactly "1" or "2".
3. DOC-25 / DOC-69: `threat_model.md:41` (T-10) and `limitations.md:149-150` say simulated and seeded calls count toward the call caps. `src/services/spend_caps.ts:35` excludes `is_simulated` rows (commit `4f426e5`).
4. DOC-24: `limitations.md:102-105` says the append-only triggers are not `ENABLE ALWAYS`, planned for "0004". Migration 0005 does it; 0004 is the enum change.
5. DOC-5: README:135, `limitations.md:75` and `operations.md:29` say the `DATABASE_MIGRATE=off` check covers "tables and columns only". It compares enum labels (`src/db/schema_check.ts:45-59`).
6. DOC-110: wave 2 limitations (fragment residue, premature sentence not dropped, reply-check residue, never-ended call, second brain, 0004 one-way, new BLOCKED proofs, wave 2 not closed) are in no limitations or runbook document, though the session log says "remains for docs/limitations.md".
7. DOC-1/2: README never mentions the kernel, reply judge or tiers, and says `sim:all` gives 49 passed. I ran it: `fixtures: 65 passed, 0 failed`.
8. DOC-39: `architecture.md:47` says Node 22+; `engines.node` is `>=26`.
9. DOC-90 (as DOC-6/DOC-90 in the text): `.env.example` still lists the retired `ADMIN_PASSWORD` and lacks `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_*`; README says it was never read.
10. DOC-77/131: `knowledge/decisions.md` jumps D-012 to D-014 (D-013 proposed, never confirmed); D-009 and D-011 are contradicted by the code and practice but not superseded.
11. DOC-82/90: Bobby's instructions "all code by opus" and the opening-message standing rules are in no decision entry.
12. DOC-93/96: checker widening (ten bypasses) and the 0005 carry-in were ruled by the coordinator, unlogged.
13. DOC-19/20: CONTEXT.md phases 0 to 4 contradict the approved K1 to 6 roadmap and D-016/D-017; `references/` is said to hold security controls and thresholds but holds only the emergency lexicon.
14. DOC-32/33: limitations L-01 ("confirm and commit are two transactions") and L-03 ("yes is the model's judgment") are no longer true.
15. DOC-7: README Brain API says `/spoken` returns 204 only and lists three event types; there are also 404/422 refusals, `spoken` on `/input`, and `spoken_report_refused` and `error` stream lines.

Runner-ups: DOC-55 (agentic recipe says no remote), DOC-128 (`.superpowers/` ledger cited as the durable ruling record does not exist and is not git-ignored), DOC-61 (Q-01 describes simulator behaviour that does not exist).

---------------------------------------------------------------------------------------------------

## Method and what I ran
Clone: `<reviewer scratch>/review_docs` (k1/kernel, `pnpm install --frozen-lockfile`). The checkout was only read. Run in clone: `pnpm boundaries` (0, "import boundaries: ok"); `pnpm typecheck` (0, ~19 s); `pnpm db:setup` (0, "migrations applied (pglite)"); `pnpm seed` twice (0, 0; "inserted 3 contacts, 1 call, 1 lead, 1 appointment, 2 tasks, 3 products", then "demo data already present; nothing changed."); `pnpm sim tests/e2e/fixtures/happy_construction_lead.yaml` (0, PASS); `pnpm sim:all` (0, `fixtures: 65 passed, 0 failed`, 2m30s); `pnpm test:pg` (exit 3, "test:pg BLOCKED: PG_TEST_ADMIN_URL is not set; no PostgreSQL server was given."); `pnpm sim`, `seed --help`, `contact:delete`, `spool:replay --help` (usage, exit 2); `pnpm sim -- <file>` fails ("cannot read fixture .../--"). Not run: `pnpm check`, `admin`, `admin:set-login`, `brain`, `chat`, `eval:live`, `retention:purge`.

---------------------------------------------------------------------------------------------------

## Section 1. Factual claims that are false, stale or missing

### README.md
**DOC-1** README:3-33. No mention of kernel, K1, harm tiers, reply check/judge, spend caps, schema gate; `grep -n -i "kernel\|K1\|reply\|tier" README.md` is empty. True at HEAD: 17 public tools each with `tier:` 0 to 4 (`src/tools/public/*.ts`), `src/adapters/reply_judge/`, migrations 0000 to 0005, 65 fixtures. The "Implemented" row (README:26) omits the reply judge and confirmation protocol.
**DOC-2** README:79 `Ran 2026-11-13: fixtures: 49 passed`. Observed 65 passed (`ls tests/e2e/fixtures/*.yaml | wc -l` = 65). README:165-173 says the `records:` line has end reason, contact id and counts; it also prints `urgent=false`.
**DOC-3** README:31-33 "Never run against a real provider" omits `src/adapters/reply_judge/anthropic.ts`; `brain`, `chat`, `eval:live` all build it (`src/cli/live_model.ts:52-90`).
**DOC-4** README:100-141. `REPLY_JUDGE_MODEL` (falls back to `LLM_MODEL`) and `REPLY_JUDGE_TIMEOUT_MS` (default 1500) are in `src/config/env.ts:44-46`, read by `live_model.ts` and `brain_server.ts`, and missing from both README tables and `.env.example`. README:102 "plus the model provider variables" is incomplete: live calls exist only when both client and judge exist (`src/http/brain/app.ts:184-186`); `/readyz` is 503 otherwise, body has `llm_configured` (`app.ts:357-368`).
**DOC-5** README:135 "That check covers tables and columns only (not enum values ...)". `src/db/schema_check.ts:9,20,45-59` also compares enum labels (reads `pg_catalog.pg_enum`; refuses `enum <type>.<label>`). `docs/database_roles.md:183-186` already says so. Same stale text: `docs/limitations.md:75` (row 8), `docs/runbooks/operations.md:29-30`. Only "not enum values" is false; constraints, indexes, triggers remain unchecked.
**DOC-6** README:138-141 ".env.example ... was not read ... may lag". It lags (DOC-90).
**DOC-7** README:233-239, 245-247. (a) `/spoken` is documented as 204; it also answers 404 `turn_not_found`, 422 `spoken_not_a_prefix`, 422 `spoken_not_shorter` (`app.ts:154-159,324-333`). (b) `/input` accepts an optional `spoken` object in every variant (`schemas.ts:28-49`). (c) The stream can start with `{"type":"spoken_report_refused","code":...}` (`app.ts:306-316`) and end with `{"type":"error","code":"internal_error"}` (`ndjson.ts:56`); README lists only `say`, `action`, `turn_end`.
**DOC-8** README:292-299 (Tests table) omits `tests/regression/` (12 files) and `tests/contract/reply_judge/`. The Real PostgreSQL row names only the booking race and runtime-role grants; `tests/postgres/` also has `action_commit_race.pgtest.ts`, `settle_once.pgtest.ts`, `w1_schema_gate.pgtest.ts`, `runtime_role_trigger_shape.pgtest.ts` (all BLOCKED). Same under-listing in `limitations.md:77-98`, `threat_model.md:38,45`.
**DOC-9** README:302-306 add-a-fixture omits the `reply_judge` script key (`tests/e2e/README.md` key table, `src/simulator/fixture_schema.ts`). `pnpm sim` takes `[fixtures_dir]` (`src/cli/sim.ts:54`), absent from README:78-79.
**DOC-10** README:310-325 layout: `adapters/` omits `reply_judge`; `services/` lists "tasks" (no such module; `ls src/services` shows none); `receptionist/` omits `confirmation_flow.ts`, `reply_check.ts`, `keypad_flow.ts`, `lookahead.ts`, `spoken_report.ts`.
**DOC-11** README:327-339 import rules: script has `owner-services-only` (`scripts/check_import_boundaries.ts:369-380`), README omits it. README:337 "Neither `src/tools/owner` nor `src/owner` exists yet" is true but `src/services/owner/negotiation_policy.ts` exists.
**DOC-12** README:350-351 "decided only in `src/domain/pricing/` and `src/domain/confirmation/`" versus CLAUDE.md:24-26 ("`src/domain/pricing/`"). README says it quotes CLAUDE.md. CLAUDE.md is the incomplete one (commit authority is `src/domain/confirmation/can_confirm.ts`).
**DOC-13** README:364 "(Q-01 to Q-23)"; `open_questions.md` runs to Q-33. Same in `config/business/business.yaml:7` ("Q-01..Q-23").
**DOC-14** README:60-89 omits `pnpm secrets` (package.json: `gitleaks detect --no-banner --redact`), relied on by `threat_model.md:40` and `agentic_recipe.md:29`.
**DOC-15** README:361-371 omits `docs/database_roles.md`, `docs/agentic_recipe.md`, `docs/sessions/`, the kernel design, the K1 plan index, the capability catalogue.
**DOC-16** README:373-381 last bullet "`docs/limitations.md` did not exist when this README was written" is history, false now; remove.

### CLAUDE.md / CONTEXT.md
**DOC-17** CLAUDE.md:53-55 "Filled in once the code exists". Proposal in Section 7.
**DOC-18** CLAUDE.md:1-10 records none of D-014 (LLM-first kernel; rulebook principle 6 set aside for this project), D-016 (Hermes-style owner agent; "owner-only voice endpoint ... small online presence" is the pre-D-016 picture), D-017 (negotiation live in K2). Bobby's standing build rules (opus for every code, test and review agent; coordinator commits RED then implementation) are only in `agentic_recipe.md:84` and the K1 plan index.
**DOC-19** CONTEXT.md:24-30 phases 0 to 4 ("Phase 2 Owner-only voice endpoint") contradict design section 6 (`llm-first-kernel-design.md:282-293`): K1, K2 live receptionist (voice, negotiation per D-017), 3 owner agent (D-016), 4 follow-up engine, 5 resale desk, 6 back office and website. K1 is not named in CONTEXT.md.
**DOC-20** CONTEXT.md:20 "Security controls, conversation policy, thresholds | `references/`". `references/` holds only `emergency_lexicon.yaml`. Thresholds are in `src/config/business.ts:158-195`. Same dead pointer: `stages/02_spec/CONTEXT.md:9`, `stages/07_review/CONTEXT.md:9` (`references/security_controls.md`).
**DOC-21** CONTEXT.md:7-20 routing has no row for the kernel design, K1 plans, `database_roles.md`, `agentic_recipe.md`, `docs/sessions/`, capability catalogue.

### docs/limitations.md (claims about code; the register walk is Section 4)
**DOC-22** :3-5, :22-25, :232, :254 "`k1/kernel` ... has not been merged to `main`", "local only: nothing is pushed, merged to `main`". `git branch -vv` in the checkout: `k1/kernel 35252fc [origin/k1/kernel]`, `main 35252fc [origin/main]`. Pushed on Bobby's word (`k1-build-continued.md:779-793`, no force; `origin` now exists).
**DOC-23** :22 heading "implemented, not yet independently verified" versus its body (:27-65: independent review of tasks 1 to 6, whole-wave review, two fresh-clone gate runs by an agent that wrote no code) and log 292-318 "Wave 1 closed". Rows O-3, O-6, O-8 (:242,245,247) repeat it. Honest claim: reviewed, gate-green in simulation, nothing on real PostgreSQL. No section describes wave 2 (confirmation protocol implemented, gate-green in simulation, not closed: no fresh-clone gate, no whole-wave review, 13b second fix round not re-reviewed; log 794-797).
**DOC-24** :102-105 "triggers are not `ENABLE ALWAYS` yet; planned for the next migration (wave 2, 0004)". 0004 is the enum change (`0004_pending_action_statuses.sql`). `0005_call_cap_index_and_always_triggers.sql` sets `ENABLE ALWAYS` on all four (commit `c7fe843`; tests `tests/integration/db/migration_0005.test.ts`, `runtime_role_trigger_shape.test.ts`). `database_roles.md:88-96` already says so; the checker refuses non-ALWAYS triggers (`append_only_triggers_not_enabled`).
**DOC-25** :149-150 "Simulated and seeded call rows count toward the caps". Fixed: `src/services/spend_caps.ts:15-17,32-35` adds `eq(calls.isSimulated, false)`; the seed marks its call simulated (`demo_seed.ts:113`). Commit `4f426e5` (13b part F). Tests: `tests/unit/receptionist/w2_13b_caps_simulated.test.ts`, `tests/integration/services/w2_13b_caps_rows.test.ts`, `tests/integration/http/w2_13b_caps_http.test.ts`. Residual to state: a real call whose provider string says "simulator" still counts (flag not settable by callers).
**DOC-26** :151-153 "no supporting index". Fixed: `src/db/schema.ts:146-147` declares `calls_started_at_idx`, `calls_from_e164_started_at_idx`; migration 0005 creates them (commit `c7fe843`).
**DOC-27** :155-158 label "model failure: spend_cap". Fixed: `src/receptionist/finalize.ts:48-68` labels "call limit reached" / "call limit could not be checked"; only real model failures say `model failure: <kind>`. Commit `4f426e5` (part A), test `w2_13b_labels.test.ts`. Same stale text: operations:198 (DOC-49).
**DOC-28** :171-172 replay text "Captured during an outage (greeting_failed)". Fixed: `src/services/spool_replay.ts:27-32` says "outage" only for outages; titles `Callback (recovered from outage)` / `Callback (recovered call)` (:248-249). Commit `4f426e5` part B.
**DOC-29** :184-186 first input before a failed greeting "not kept and not screened". Fixed: `src/receptionist/call_session.ts:78,221-247` (`keepUnhandledInput`), `caller_input.ts`. Commits `4f426e5`, `524c1f4`; tests `w2_13b_first_input.test.ts`, `w2_13b_never_unscreened*.test.ts`, `w2_13b_emergency_outage.test.ts`.
**DOC-30** :200-204 replayed calls dated at replay time (owner wave 2). Fixed: `spool_replay.ts:205-215` sets `startedAt` to `recorded_at`; no `recorded_at` raises audit `spool_replay_undated` (:24); :262-264 ends the call at the captured time. Commit `4f426e5`; tests `tests/integration/services/w2_13b_replay.test.ts`, `w2_13b_replay_actions.test.ts`, `w2_13b_replay_file.test.ts`.
**DOC-31** :205-206 spool rewrite race, "must be closed before any live call. Owner: K2". Narrowed, not closed: `src/adapters/spool/file_spool.ts` (commit `df69d1f`, part P) removes only lines the last read saw and keeps later appends; its comment (~:143-149) still says a window of microseconds between check and rename remains. Reword.
**DOC-32** :288-293 L-01 "Confirm and commit are two transactions". Now one (`src/services/action_commit.ts:23,89-93`, wave 2 task 6; log 464-493).
**DOC-33** :292 L-03 "Whether the caller said yes by voice is the model's judgment". Now a separate judge model plus a code allow-list (`src/receptionist/reply_check.ts`, `src/domain/confirmation/reply.ts`); no `confirm_action` in `src/`; commit has two callers, reply flow and keypad (`can_confirm.ts:12-16`). Mitigation column omits "read-back reported heard in full" and "keypad exactly 1 or 2".
**DOC-34** :298 L-09 file sizes. `registry.ts` is now 344 lines. Over 400: `inspection.ts` 648, `contacts.ts` 500, `calls.ts` 422, `db/schema.ts` 422. Near: `live_calls.ts` 398, `http/brain/app.ts` 394, `intake.ts` 385, `spoken_claims_guard.ts` 381.
**DOC-35** :217-230 "Working ... at e125ddd": "90 files, 1573 tests", "49 simulated calls". Dated and honest, but no current-head row. Observed: 65 fixtures pass; session log records 3,490 tests in 226 files at `df69d1f` (coordinator's run; I confirmed only 226 files via `vitest list --filesOnly`).
**DOC-36** :77-98 lists only the booking race and `runtime_role*.pgtest.ts` as never-run proofs; wave 2 added `action_commit_race`, `settle_once`, `w1_schema_gate`, `runtime_role_trigger_shape` (log 342, 742).
**DOC-37** :252-254 "agreed fixes ... about to start" and :16,:307 "merging `wip/round2-remediation`". D-014 changed route; design (`llm-first-kernel-design.md:377`) says the wip branch is not merged and only some tests may be reused. `wip/round2-remediation` (`a42abfd`) exists on origin, not an ancestor of `main`. Restate against the K1 plan.
**DOC-38** :303-307 "Gates that need Bobby" omits a PostgreSQL 15+ server and superuser login for `pnpm test:pg` and a model key for the truth pass (log 316-318; the key appears only in the :265-272 table).

### docs/architecture.md
**DOC-39** :47 "Node 22+". `engines.node >=26`, `.nvmrc` 26, D-010, E-01, README:37.
**DOC-40** :63 services list has a nonexistent `tasks`, omits spend caps, retention, spool replay, pending-action commit/settle, negotiation, `services/owner/`. :69 adapters "llm, voice, telephony, messaging, clock, ids": `voice`, `telephony` do not exist (:11,:34 present `VoiceTransport` with no "not built" marker; README:9-10 says so); real set: clock, ids, llm, logging, messaging, reply_judge, spool.
**DOC-41** :76-78 "`receptionist` imports `tools/public`, `adapters` ports and `domain/safety`". `src/receptionist/reply_check.ts:8` imports `../services/pending_actions.js`, and it imports `domain/confirmation`. The boundary script has no `receptionist` rule except `no-owner-from-public`. "`domain` imports nothing but itself" ignores `zod`, `libphonenumber-js`, `yaml` (`check_import_boundaries.ts:219`).
**DOC-42** :101-109 Confirm-before-commit is stale: "`confirm_action` commits only if (a) a caller turn arrived after the read-back, (b) unchanged, (c) not expired ... the model's bounded judgment ... When recognition confidence is low the read-back offers 'press 1 ...'". Code: no such tool; `canConfirm` order is status, expiry, payload hash, read-back reported spoken, caller-turn ordering, channel (`can_confirm.ts:36-70`); yes comes from the reply check; low confidence gives an "unclear" verdict (`reply_check.ts:108`), re-asked, keypad after `unclear_replies_before_keypad` = 2 (`business.ts:183`) unclear replies or a judge failure, and only exactly "1" or "2" (log 669-677); one pending action per call; a proposal ends the turn; TTL 180 s.
**DOC-43** :80-99 turn lifecycle. Step 5 omits wave 2: the server holds each model sentence until it knows what follows, a sentence immediately before a tool call is never spoken or stored (log 451-463), tool results carry code-spoken `speak` text. Step 4 omits that the server speaks the read-back and the turn ends on it. Step 2 omits that the emergency screen runs before any database access in a speech turn (log 749-754).
**DOC-44** :113-120 failure policy lacks call caps (over 20 per number / 500 per day, or a failed cap check: code-spoken lines, no model) and a non-outage database error in the greeting (spool reason `greeting_failed`).

### docs/threat_model.md
**DOC-45** :3-5 "not yet independently verified"; no row revised for wave 2. T-04 (:35) "DTMF path on low confidence" is wrong (DOC-42); omits reply judge, allow-list, heard-in-full requirement, one pending action per call, keypad exact "1"/"2". Proof column "unit + e2e" names no files.
**DOC-46** :20-26 and the threat table have no entry for: caller reply text sent to a second model (reply judge: injection, failure kinds timeout/aborted/provider_error/bad_answer); model-supplied fragments the server itself speaks (name, email, address shape rules and accepted residue, log 379-442); the transport's `/spoken` report as an input (F-R2-08 was a security finding; wave 2 task 8 checks reports against the emitted turn); sentence-holding.
**DOC-47** :45 (T-14) omits migration 0005 (`ENABLE ALWAYS`; replica mode no longer skips the triggers) and `runtime_role_trigger_shape` tests (`tests/integration/db/`, `tests/postgres/`).
**DOC-48** :39 (T-08) cites `src/receptionist/input_handlers.ts` for redaction. Call sites are `caller_input.ts` (split out of `input_handlers.ts` by `4f426e5`), `cross_turn_card.ts`, `finalize.ts`, `spoken_report.ts`, `src/services/tool_invocations.ts`; `input_handlers.ts` has only a comment. T-08 cites R2-L4, which has no register row (DOC-110).
**DOC-69** :41 (T-10) "The caps are soft under concurrent starts and count simulated calls. Reply-check model requests arrive in wave 2 and are counted there (R2-W2-E1)". "count simulated calls" is false (DOC-25). The reply-check requests have arrived and are counted against the per-call model-request cap; at the cap the judge is not called and the verdict is `cap_reached` (`reply_check.ts:93`, `ReplyCheckVia`; plan review round 3 row R2-W2-E1 FIXED). Rewrite in the present tense.
**DOC-70** :35 T-04 proof "unit + e2e": name the files (`tests/unit/confirmation`, fixture `confirm_before_read_back_heard`, wave 2 reply-check tests).

### docs/runbooks
**DOC-49** operations:198 "labels it 'model failure: spend_cap'": stale (DOC-27).
**DOC-50** operations:29-30 schema check "tables and columns only": stale (DOC-5).
**DOC-51** operations:158-161 task "Callback (recovered from outage)": only outage-reason records get it; others get "Callback (recovered call)" (`spool_replay.ts:248-249`).
**DOC-52** operations has no procedure for migration 0004, which the log says is "a one-way enum change (stop the brain, copy the database, migrate as the owner, start the new code; an old brain left running fails every keypad decline)" (`k1-build-continued.md:355-357`, "recorded for the docs"). `database_roles.md:151-158` has the 0005 lock note; 0004 appears only in `limitations.md:104`.
**DOC-53** operations sections 6 and 7 do not say a second brain process on one database closes the first one's pending read-backs at start-up and in the idle sweep (`app.ts:90-91` comment; log 686-688, 716-719), nor what a restart does to pending read-backs. README:249-250 and `staging_call.md:99` mention only session memory.
**DOC-54** staging_call:99-103 "below the configured threshold the session asks the caller to press 1 or 2": see DOC-42. :26 lists only the Anthropic LLM adapter as needing a key; the reply judge needs the same key.

### Other documents
**DOC-55** `agentic_recipe.md:15` "the working clone has no remote on purpose, so there is no remote gate and no branch protection" and :95 "Trigger: Bobby creates a remote". `origin` exists (`https://github.com/DreadpiratePickles/gandalf.git`), pushed 2026-11-13; the recipe's review trigger (:109 "a remote or CI created") has fired. No CI (no `.github/`); branch protection unknown.
**DOC-56** `agentic_recipe.md:3` "rulebook Phase 1.5 (principle 21)", `replan-research.md:237` "principle 18". The rulebook at `~/Documents/icm/DEVELOPMENT_METHODOLOGY_AND_CODING_RULEBOOK.md` on this machine has principles 1 to 17 and phases 0 to 10, no Phase 1.5, no 18 or 21 (the logs came from another machine, `/Users/bobbymeher`). agentic_recipe:19,20,84 cite "`~/.claude/CLAUDE.md` rule 3/4"; that file has no rules numbered that way. Could not check the other machine.
**DOC-57** `agentic_recipe.md:29` lists `pnpm audit --prod` under "Source: `package.json`"; it is not a script (`pnpm secrets` is).
**DOC-58** `docs/superpowers/plans/2026-11-13-k1-kernel-index.md:24-25` "no `origin` remote on purpose": stale since the push.
**DOC-59** `stages/03_plan/CONTEXT.md:9` and `stages/08_release/CONTEXT.md:32` cite `knowledge/gotchas.md`; it does not exist (`knowledge/` holds `decisions.md` only).
**DOC-60** `stages/06_verify/CONTEXT.md:15` ("mobile needs both platforms"), `07_review:13,15,31` ("RLS and grants", "reset links in logs", "APP-C27"), `08_release:13,16,28` ("store submit", "APP-006", "kit's read-only verifier") are product-app template text for things this project does not have; `05_implement:23` "demo mode".
**DOC-61** `open_questions.md:13` (Q-01) "the simulator refuses to start a *staging* call while it is unset": no such code (`grep -rni staging src` empty); with no business name the greeting uses the unnamed line (`src/receptionist/greeting.ts:17-19`); there is no "configured placeholder".
**DOC-62** `open_questions.md:41` (Q-19) "transcripts kept 90 days (configurable)" omits `record_days` 730 and `audio_days` 30 (validated, unused) (`business.ts:188-195`).
**DOC-63** `config/business/README.md` `limits` and `pricing` rows omit `limits.unclear_replies_before_keypad` (2), `limits.unheard_prompts_before_close` (2) (`business.ts:183,185`) and `pricing.quote_confirmation_line` ("Prices are confirmed in writing.", `business.ts:158-162`).
**DOC-64** `plan_errata.md` ("Errata override the plan text they name") ends at E-08 (2026-11-12). Unrecorded K1 departures: tasks 3b, 3c, 8, 13b added; Task 4 plan defect (bare 3-digit numbers refused as money, log 372-388); six plan-versus-code mismatches found by the Task 7 writer (log 199-200); stale plan file counts (log 328-329); Task 5 probe via the adapter because the import boundary outranks the brief (117-125); wave 2 tasks forced sequential (353).

---------------------------------------------------------------------------------------------------

## Section 2. Commands in README and runbooks
All scripts named in README:60-89, 190-193 and the runbooks exist in `package.json` (`typecheck lint format test boundaries check db:generate db:migrate db:setup db:grant-runtime seed admin admin:set-login brain chat eval:live contact:delete spool:replay retention:purge sim sim:all test:e2e test:pg secrets`). Flags verified in source: `seed [--force-demo]` (`seed.ts:24,35`), `contact:delete --contact-id <uuid> [--confirm]` (`contact_delete.ts:31`), `spool:replay [--dir <path>]` (`spool_replay.ts:27`), `retention:purge [--confirm]` (`retention_purge.ts:36`), `db:grant-runtime --runtime <role> --owner <role>` (`db_grant_runtime.ts:21`), `sim <fixture.yaml | --all> [fixtures_dir]` (`sim.ts:54`). Outputs matching the README: boundaries, db:setup, seed (both runs), test:pg (exact text, exit 3), `pnpm sim -- file` failure, the esbuild "Ignored build scripts" warning.
**DOC-71** README:79: 49 versus 65 observed (DOC-2).
**DOC-72** README:78-79: `[fixtures_dir]` undocumented (DOC-9).
**DOC-73** README:60-89: `pnpm secrets` missing (DOC-14).
**DOC-74** README:135, operations:29: enum-label check not stated (DOC-5).
**DOC-75** README:165-173: `records:` line also prints `urgent=` (DOC-2).
**DOC-76** README:71 `pnpm typecheck` "Not run": it exits 0 in ~19 s. (No error in the document; it can now say "Ran".)
Not run (forbidden or needs input): `admin`, `admin:set-login`, `brain`, `chat`, `eval:live`, `retention:purge`, `contact:delete --confirm`, real `spool:replay`, real `db:grant-runtime`, `PGLITE_DATA_DIR= pnpm db:migrate`, `db:generate`, `lint`, `test`. README "Ran" results for those are not re-derived.

---------------------------------------------------------------------------------------------------

## Section 3. Decision-log completeness
`knowledge/decisions.md` holds D-001 to D-012 and D-014 to D-021 (latest is wave 1). **No D-013.** `docs/decisions/` has only ADR 0001 and `open_questions.md`; nothing below is recorded there. Wave 2 has no entry. Logs: "K" = `docs/sessions/2026-11-13-k1-build-continued.md`; "R" = `2026-11-13-replan-research.md`; "G" = `2026-11-13-grok-supervised-review.md`; "P" = `2026-11-12-phase0-receptionist-core.md`. FBTC = marked "FOR BOBBY TO CHECK" in the log (at least 16 occurrences).

**DOC-77** G:124 "D-013 (proposed, Bobby to confirm): the working clone used by an auto-approving agent has no `origin` remote; pushes happen only from a supervisor step after Bobby's word." Never confirmed or recorded; number skipped; premise overtaken by Bobby's push order (K:779-793). Who: coordinator proposed.
**DOC-78** P:55-57 Remediation scheme: spec supersessions first (`5e7e0c8`), then two deep-tier workers on disjoint files. Who: coordinator.
**DOC-79** P:69-73,104-108 Bobby: "make a new private github repo called gandalf and push it"; the coordinator parked unfinished work on `wip/round2-remediation` (`a42abfd`, expected red), `main` at last green. Who: Bobby (push), coordinator (parking).
**DOC-80** G:33-37 The coordinator removed `origin` from the working clone so an auto-approving agent could not push. Who: coordinator.
**DOC-81** R:18-23 Bobby's LLM-first instruction: D-014 records the rulebook override but not the coordinator's reading "does not by itself remove the commit-point rules in CLAUDE.md invariants 3, 4, 6", which D-015 does not confirm. Who: Bobby, coordinator.
**DOC-82** R:213-214 Bobby in chat: "i hope youre using opus agents to write the code as i want the code to be watertight". Ruling: every code, test and review agent is opus; sonnet only where no code is written. In the plan index, `agentic_recipe.md:84` and memory only; it overrides the owner's 2026-11-05 "sonnet/haiku for most work" instruction in `~/.claude/CLAUDE.md`, also unlogged. Who: Bobby.
**DOC-83** R:226-237 Coordinator decisions on plan review round 1 (design amendments to 5.3/5.4): one pending action per call; a proposal ends the turn; `awaitingReplyFor`; read-backs do not speak `purpose`; a reply ending in "?" is never plain; judged "agreed" with a digit, "but/not/except" or a long reply is unclear; failed reply check goes to keypad; orphaned pending actions closed at start and in the idle sweep; decline-then-hang-up raises a task; wave 1: unreplayed spool records never age-purged, purge skips unfinished work, activity counts calls from the contact's number. Who: coordinator.
**DOC-84** R:267-273,286-291 Bobby wants the voice "as real as possible", ElevenLabs first: only an ADR 0001 addendum that says "Nothing below is a decision". The preference (ElevenLabs first, test through the 8 kHz path, timing before voice) is not in the decision log. Who: Bobby.
**DOC-85** R:299-303 Round-2 decisions: read-backs stored unwrapped; a prompt counts as heard when the whole read-back was covered; at most two unheard repetitions then close with a task; `/input` may carry the previous spoken report; every prompt refreshes expiry; rejected details never stored; reply-check requests count toward the model-call cap; activity counts calls from the contact's number under any ownership. Who: coordinator.
**DOC-86** R:322-330 Round-3 decisions (a refused embedded report is audited and dropped, input still runs; "rejected by the caller" defined on `declined` or `closed_by: "caller"`; settle idempotent) and the stop rule (three plan-review rounds; last fixes unreviewed, disclosed). Who: coordinator.
**DOC-87** R:351-355 Planner defaults "he may change", never put as questions: retention 730/90 (partly Q-19), call caps 20 per number / 500 per day, policy list limits, wording of every fixed line. Caps, list limits and wording are in no entry.
**DOC-88** R:357-361 Bobby "Yes, start building": go-ahead for wave 0 and 1, local commits on `k1/kernel`, no push. Who: Bobby.
**DOC-89** R:365-370 Build rulings: three opus roles per task, agents never commit, coordinator commits per task (RED commit then implementation), no separate worktree, the three plan reviews stand as pre-flight scan. D-011 ("main session commits each wave") is silently superseded; "no worktree" departs from the rulebook's Git rule 13 with no recorded reason. Who: coordinator.
**DOC-90** K:12-23 Bobby's standing instructions in the opening message (three opus agents per task; coordinator commits RED then implementation; strengthen proofs that pass without the behaviour before freezing; reviewers' minors fixed if they could lose a lead, delete data wrongly or weaken authority; real-PostgreSQL proofs BLOCKED not faked; stop only for irreversible, security-sensitive, off-machine, three failed review rounds, broken plan). Who: Bobby. Not in the decision log. (Note: DOC-90 is also referenced in DOC-6 and DOC-38-area text as ".env.example"; the `.env.example` finding is the first item under Section 6 "Dead and stale files" below, DOC-136.)
**DOC-91** K:43-47,55 Task 3b rulings: non-outage cap-check failure is a capped call with audit `spend_cap_check_failed`; mode and audit set before the first greeting sentence; warning logged before the audit. D-019 records the first half only. Who: coordinator.
**DOC-92** K:114-125 Task 5 rulings: harness file is the implementer's; second connection gets its own id range; race tests assert different backend pids; probe through the existing adapter because the import boundary outranks the brief. Who: coordinator.
**DOC-93** K:170-180,189 "widen the checker now" (ten bypasses, new refusal classes, `pg_` names refused, rounds 2 and 3, "fix it, not document it" for predefined-role ownership). D-018 covers only "code beyond documented", D-020 only the PGlite tests. The widening, its cost and the deferrals (ENABLE ALWAYS to wave 2, start-up role check to K2) are unlogged. Who: coordinator.
**DOC-94** K:224-225 operations runbook added to Task 7's scope. Who: coordinator (minor).
**DOC-95** K:241-248 / D-021 omits two Task 8 parts: the call-data erasure gets its own `call_data_expired` audit row, and one definition of blank markers (`src/services/retention_markers.ts`). Who: coordinator.
**DOC-96** K:347-352 Wave 2 Task 3b: schema check compares enum labels; migration 0005 makes the triggers fire always and adds the call-cap indexes; the runtime-role checker requires the triggers. Who: coordinator. (Reverses `limitations.md`'s "wave 2, 0004" plan.)
**DOC-97** K:353,355-357 Wave 2 tasks strictly sequential; 0004 is one-way. Who: coordinator.
**DOC-98** K:379-388 (FBTC) Task 4: fragments checked against an empty ledger; a digit-only money hit does not block (street numbers). Superseded by DOC-99.
**DOC-99** K:413-419,430-433 (FBTC) Task 4 rounds 1 and 2: exemption only for a leading number the guard parsed no price for; name/address shape rules (word and length caps, allowed characters, periods only after initials or listed abbreviations); tidy once; accept `&`, more abbreviations, six-word names. Who: coordinator.
**DOC-100** K:434-442 (FBTC) "No further filtering of read-back fragments in K1"; residue accepted, to be measured with a real model. Who: coordinator.
**DOC-101** K:481-485 Task 6 fix round 1: end-of-call stores details only when the newest save was pending or failed; two refusals in the commit path speak the fixed "did not go through" line with an owner task; bound call id cannot be overridden. Who: coordinator.
**DOC-102** K:497-506,518-525,531-535,542-550 (all FBTC) Task 7: what lets a spoken "yes" commit: correction-word lists (withdrawn), then an allow-list (no "?", at most 12 words, every word on a fixed list; 72 then 63 words; "to"/"for" only before me/us/you; positional rules for "correct", "is", "do"; "I" only before agree/agreed); failure kinds (timeout, aborted, provider_error, bad_answer; never text); API key must not appear when printed. Who: coordinator.
**DOC-103** K:561-564 (FBTC), 577-579 Task 8: a report inside the next input that fails for any reason is dropped like a refused one (code "error"), input still runs, lock always released; a report is applied whole or not at all. Who: coordinator.
**DOC-104** K:581-584,599-604 (FBTC) Task 9: 13 red cases added to the rewrite list; replayed proposal result not read out; a prompt not starting with the stored read-back can never be awaited; a proposal in the same response as "end the call" is still read out; no wave gate or real call before task 13. Who: coordinator.
**DOC-105** K:613-616,634-639,654-656,671-677 (FBTC) Tasks 10 to 12: four fixture replies replaced; at the model-call cap a plain yes/no to a heard keypad prompt is honoured then the call closes; "nothing was saved" line reworded; keypad acts only on exactly "1" or "2" (optional `#`), keypad "2" cannot write "declined" through the commit function. Who: coordinator.
**DOC-106** K:680-685 (FBTC),707-719,733-737 (FBTC) Task 13: caller details never stored mid-call (owner task at once on a lapse; stored or not once at call end); each tool's latest request settled, one follow-up task names every unfinished one; closing an action and raising its task are one transaction; sweep leaves calls with recent activity alone; no unconfirmed phone value stored for a contact with a confirmed or raw number, and never taken from another contact. Who: coordinator.
**DOC-107** K:721-725,749-775 (FBTC) Task 13b: simulated/seeded calls excluded from caps by the `is_simulated` flag; spooled emergency replayed as urgent; emergency check before the database; keyed 9-1-1 is an emergency; no caller input dropped unscreened; fullest spool record wins; both halves of a split card redacted; a live call never attaches to a simulated row; replayed call ends at captured time; a one- or two-digit lexicon entry cannot turn "press 1" into an emergency. Who: coordinator.
**DOC-108** K:779-788 Bobby: "push to github and merge now as usage is at 98%". The coordinator merged only to `7c5a689`, the last gate-green commit, leaving the red-proof commit unmerged. Who: Bobby, coordinator.
**DOC-109** K:789-793 Bobby named the repository "gandalf"; `main` fast-forwarded to `df69d1f` and pushed with `k1/kernel`, no force; `origin` re-added. Closes D-013's premise. Who: Bobby.

---------------------------------------------------------------------------------------------------

## Section 4. Limitations register walk (`docs/limitations.md`)
TRUE = still true at HEAD; STALE = code changed; REWORD = true, wording old.
- Header/wave 1 prose: lines 3-5,24,232,254 STALE (DOC-22); line 22 heading REWORD (DOC-23); :27-65 gate records TRUE as dated records (no HEAD gate recorded, DOC-35).
- Wave 1 task table :67-75: all rows TRUE as to code; rows 3 and 8 contain stale facts ("tables and columns only", DOC-5; capped-call label via DOC-27).
- Real-PostgreSQL section :77-98: BLOCKED TRUE (reproduced); proof list incomplete (DOC-36); "runtime role keeps UPDATE on `negotiation_policies`" TRUE (`database_roles.md:216-219`).
- Limits of runtime-role work :102-114: :102-105 STALE (DOC-24); no start-up check of the running role TRUE (`grep current_user|session_user src` empty); predefined-role branch TRUE (`runtime_role_check.ts` has the oid-below-16384 branch); helper never run, check only at command time TRUE.
- Accepted limits: (1) purge race Task 8 text TRUE; "still not covered" `writeCallerDetails` without `deleted_at IS NULL` TRUE (`src/services/contacts.ts:330,350` filter on id only). (2) spool gate TRUE. (3) caps: soft under concurrency TRUE; simulated/seeded counted STALE (DOC-25); no index STALE (DOC-26); withheld caller ID TRUE (`spend_caps.ts:50-51`); label STALE (DOC-27); non-E.164 stored null TRUE (`caller_id.ts`); cap-check failure is a capped call TRUE (D-019); no token budget, 120/200 TRUE (`business.ts:176-178`). (4) greeting failures: call row open and empty disclosure timestamp TRUE (no `recordDisclosure` in `spool_replay.ts`); replay skips transcript when turns exist TRUE (`:218-222`); "outage" wording STALE (DOC-28); later-turn non-outage error uncaught TRUE (`call_session.ts:229-232` rethrows unless `greetingBroke`); first input not kept STALE (DOC-29); end-of-call spools on any error TRUE. (5) caller-ID normalising in the transport TRUE. (6) policy drift raises no owner task TRUE (`negotiation.ts:87` audit only).
- Deferred from whole-wave review: replay dating STALE (DOC-30); spool rewrite race REWORD (DOC-31); disclosure timestamp not set by replay TRUE; no safe minimum for retention periods TRUE (`business.ts:187-195`); dry-run applies migrations TRUE (not run); blank `approved_by` and concurrent activation errors TRUE as read (`src/services/owner/negotiation_policy.ts:43,91`; not executed).
- "Working ... e125ddd" REWORD (DOC-35).
- Open findings: O-1 TRUE (card across keypad entries "not detected (wave 4)", log 686-688); O-2 TRUE (wave 3; row not updated for task 13's overwrite rules); O-3 REWORD (Task 1 was independently reviewed, log 372-375); O-4, O-5 TRUE (guard frozen: `git diff a5fce96 HEAD` over `spoken_claims_guard.ts`, `price_context.ts`, `tests/unit/safety` is empty); O-6 REWORD (trigger clause partly answered by 0005); O-7 STALE (README stale again); O-8 REWORD (mutants run by an independent reviewer, K:75-93); R2-L2 TRUE (`auth.ts:38-67`, per-address only); R2-L3 TRUE (`0003...sql:9`); R2-L6 TRUE (`login_store.ts:198`).
- Inspection login, Implemented-never-run (anthropic row omits the reply judge, DOC-3), Not built: TRUE.
- Known weaknesses: L-01 STALE (DOC-32); L-02 TRUE; L-03 STALE (DOC-33); L-04 to L-08 TRUE; L-09 REWORD (DOC-34); L-10 TRUE; L-11 TRUE and confirmed (DOC-136); L-12 TRUE.
- Gates :303-307 REWORD (DOC-37, DOC-38).

**DOC-110** Gaps. (A) Findings missing from the register: R2-L1 (floor bracket via `target_below_floor`; partly under O-3), R2-L4 (argument redaction skips non-string carriers and UUID-shaped strings; cited by `threat_model.md:39`), R2-L5 (residual guard/redaction gaps), F-R2-04 (card over three turns), F-R2-05 (digit words with fillers), F-R2-06 (labelled CVV without a card), F-R2-07 (symlinked login file, same family as R2-L6), F-R2-08 (`/spoken` for another turn overwrites its stored text; probably closed by wave 2 task 8, not verified), F-R2-09 (README stale). (B) "Remain for docs/limitations.md" items never added (none of these strings occurs in `limitations.md`): K:390 the frozen guard finds nothing in "12 Maple Road, 500 off"; K:441-449 read-back fragment residue ("500 off", "paid in full", "nothing to pay", hyphenated or dotted terms like "no-charge", look-alike letters, "1/2 off", leading number then a price word the guard misses, short run-on phrases, run-together words; some pinned as "known residue" tests); K:461-463 only the sentence right before a tool call is dropped, an earlier premature sentence in the same reply is still spoken; K:549-550 residue no word rule catches (sarcasm, a misheard digit landing on a list word, "Thank you" as a closing; "uh huh" re-asked on purpose); K:745-746 a call never ended after a mid-call close, a second brain process at start-up voids the first one's pending read-backs, a failure that repeats on every sweep; K:640-641,650-653 details whose read-back lapsed are kept only via the owner task, and at the model-call cap each further unclear reply gets the keypad prompt again (bounded by per-call limits); K:686-688 card across keypad entries (wave 4); K:356-357 0004 one-way; the reply-judge adapter has never run against a real model; the wave 2 real-PostgreSQL proofs (DOC-36); wave 2 not closed (DOC-23). (C) Two remote branches `origin/cursor/improvement-plan-5123` and `origin/cursor/improvement-plan-87da` each add `docs/IMPROVEMENT_PLAN.md` (340 lines, not on `main`); no document mentions them (`grep -rn "cursor/" docs README.md CLAUDE.md knowledge` empty).

---------------------------------------------------------------------------------------------------

## Section 5. Open questions (`docs/decisions/open_questions.md`)
**DOC-111** Q-09 (:21) and Q-27 (:64): defaults remain correct, but D-017 answers part of Q-27 (an accepted offer stays a proposal the owner confirms "unless he and the client decide otherwise"; negotiation live in K2 once a pricing policy is approved). Status should read "partly answered (D-017)".
**DOC-112** Q-22 (:44) and Q-32 (:69) overlap (outbound calls and texts); merge or cross-reference.
**DOC-113** Q-26 (:63) "No types configured; booking requests go to the owner" is consistent with D-015 call 2 ("bookings start as `draft` per appointment type") without citing it.
**DOC-114** Q-01 states non-existent code behaviour (DOC-61); Q-19 incomplete (DOC-62).
**DOC-115** Not registered, raised in the logs: (a) call caps 20/500 as client-facing numbers (K:351-355; Q-19 covers retention only); (b) policy list limits and every fixed line's wording as defaults "he may change"; (c) a PostgreSQL 15+ server and superuser login for `pnpm test:pg`, and whether to start Docker or install PostgreSQL (K:316-318); (d) the FBTC rulings awaiting his check; (e) whether to keep the build ledger until he has read the rulings (K:313-314); (f) D-013 (DOC-77); (g) Hermes Agent evaluation before the owner phase (D-016); (h) ElevenLabs-first and 8 kHz test gates (ADR 0001 addendum); (i) grok's scope opinion "defer negotiation and the inspection UI" (G:119-120): negotiation answered by D-017, inspection UI not.
**DOC-116** No question has status `answered`; none other than DOC-111 was answered by a later decision.
**DOC-117** `open_questions.md:3` "Dated 2026-11-12" though it contains the 2026-11-13 block (:57).
**DOC-118** `0001-voice-stack.md:3-4,18,38-40` Decision 1 rests on R-11 ("text that can be checked before it becomes audio"), while D-014 makes structural speech, not the word filter, the primary control. The research session concluded "ADR 0001 stands" (R:110-115); no decision entry says so.

---------------------------------------------------------------------------------------------------

## Section 6. Contradictions, dead references
**DOC-119** Node: architecture:47 (22+) versus package.json, `.nvmrc`, D-010, E-01, README:37, agentic_recipe:13.
**DOC-120** Schema-check scope: README:135, limitations:75, operations:29 versus `database_roles.md:183-186` and `schema_check.ts`.
**DOC-121** Triggers: limitations:102-105 versus `database_roles.md:88-96` and migration 0005.
**DOC-122** Branch state: limitations:5,24, k1 index:24-25, agentic_recipe:15,95 versus git and K:779-793.
**DOC-123** Fixture count: README:79 (49) versus 65; limitations:48,61,222 are dated records but no current figure exists.
**DOC-124** Question range: README:364 and `business.yaml:7` (Q-23) versus Q-33.
**DOC-125** Authority modules: README:350-351 versus CLAUDE.md:24-26.
**DOC-126** limitations:22 heading versus its body.
**DOC-128** Dead paths: `knowledge/gotchas.md` (stages/03:9, 08:32); `references/security_controls.md` (stages/07:9); "references/ (tokens, voice, security controls, money model)" (stages/02:9); CONTEXT:20; `.superpowers/sdd/2026-11-13-k1-w1-uncontested-fixes/progress.md`, `.../k1-w2-protocol/progress.md`, `roles.md`, `task-N-brief.md`, cited as the durable ledger of every ruling (R:366-370; K:29,43,313-314,322). The directory does not exist in the checkout (`ls .superpowers` fails); the log says "git-ignored scratch" but `.gitignore` has no `.superpowers` entry. The rulings are recoverable only from the session logs.
**DOC-129** Dangling methodology ids: "principle 18", "Phase 1.5 (principle 21)", "`~/.claude/CLAUDE.md` rule 3/4" (DOC-56).
**DOC-130** Ids: R-01 to R-22 (spec), K-01 to K-15 (design), W1-B1, W1-C4, R2-W2-E1 all resolve. R2-L1, R2-L4, R2-L5 are defined only in `stages/07_review/output/2026-11-12-phase1a-security-review-round2.md` (DOC-110).
**DOC-131** D-numbers: skips D-013 (DOC-77). D-009 (confirmation "is the model's bounded judgment") is contradicted by D-015 and the code but no entry names it superseded; D-011 ("main session commits each wave") is contradicted by per-task commits (DOC-89); D-006 is superseded by D-017 for K2 only (D-017 says so). Append superseding entries for D-009 and D-011.
**DOC-132** Commit hashes: every 7-hex hash in README, CLAUDE, CONTEXT, limitations, architecture, threat_model, database_roles, plan_errata, agentic_recipe, runbooks, decisions and the four session logs resolves (`git cat-file -e <h>^{commit}`, 0 failures). No dead commit references.
**DOC-133** Branches: `wip/round2-remediation` exists on origin and is not an ancestor of `main`; limitations:16,307 correct. `cursor/improvement-plan-*` undocumented (DOC-110C).
**DOC-134** Untracked in the checkout at audit time: `docs/sessions/2026-11-14-resume-wave2-close-full-review.md`, `stages/07_review/output/2026-11-14-core-correctness-review.md`, `stages/07_review/output/2026-11-14-hygiene-scan.md`. A fifth session log exists; not audited (uncommitted, outside the four named).
**DOC-135** Stage 05 lacks the `## Loop` section the rulebook (principle 17) asks of looped stages and does not point to the loop contract in `k1-kernel-index.md:248`.
**DOC-136** `.env.example` (L-11 and README:138-141 confirmed): line 9-10 still has `ADMIN_PASSWORD` ("Required. Password ... (min 8 chars)"; retired, README:204 says it is no longer read); lacks `ADMIN_LOGIN_FILE`, `BRAIN_HOST`, `BRAIN_PORT`, `REPLY_JUDGE_MODEL`, `REPLY_JUDGE_TIMEOUT_MS`; line 6 calls `BRAIN_API_TOKEN` "Required" (only `pnpm brain` needs it); `PGLITE_DATA_DIR`, `SPOOL_DIR`, `DATABASE_MIGRATE`, `PG_TEST_ADMIN_URL` are absent (read directly from `process.env`, README:126-136). Evidence: `src/config/env.ts:29-51`.

---------------------------------------------------------------------------------------------------

## Section 7. Proposed CLAUDE.md "Commands" section (replaces lines 53-55)

```markdown
## Commands

Run from the repository root. Node >=26, pnpm 10.33.4. No Docker and no database server: the
database is PGlite under `var/pglite` unless `DATABASE_URL` is set.

The gate (before every commit; takes minutes):
- `pnpm check`: `biome check .`, `tsc --noEmit`, the import-boundary check, then `vitest run`
- `pnpm sim:all`: every conversation fixture in `tests/e2e/fixtures/` with the scripted model

Pieces of the gate:
- `pnpm lint` (biome check), `pnpm format` (biome check --write: rewrites files), `pnpm typecheck` (tsc --noEmit)
- `pnpm boundaries`: import-boundary check (`scripts/check_import_boundaries.ts`)
- `pnpm test`: all vitest tests; `pnpm test:e2e`: `tests/e2e` only
- `pnpm test:pg`: real-PostgreSQL proofs in `tests/postgres/`; needs `PG_TEST_ADMIN_URL` (a PostgreSQL 15+ superuser login Bobby supplies); unset prints `test:pg BLOCKED: ...` and exits 3; not part of `pnpm check`
- `pnpm secrets`: gitleaks over history (not part of `pnpm check`; needs gitleaks)

Database:
- `pnpm db:generate`: write a SQL migration from `src/db/schema.ts` (review the SQL)
- `pnpm db:migrate` / `pnpm db:setup`: apply migrations to `DATABASE_URL` or PGlite (owner role; always migrates)
- `pnpm db:grant-runtime --runtime <role> --owner <role>`: grants and privilege check for the non-owner runtime role (Bobby runs it; `docs/database_roles.md`)
- `DATABASE_MIGRATE=off`: servers and CLIs skip migration (runtime role has no CREATE)

Run and inspect:
- `pnpm seed [--force-demo]`: fictional demo rows flagged `is_seeded`; refuses in production
- `pnpm sim <fixture.yaml>`: one simulated call with transcript and timings (`pnpm sim -- <file>` does not work); `pnpm sim:all` runs all
- `pnpm admin:set-login`: Bobby only, interactive, TTY only (invariant 12)
- `pnpm admin`: read-only inspection UI on 127.0.0.1:4301; refuses without the login file; agents do not run it
- `pnpm brain`: brain HTTP API on 127.0.0.1:4300; needs `BRAIN_API_TOKEN`, `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `LLM_MODEL` (optional `REPLY_JUDGE_MODEL`); agents do not run it
- `pnpm chat`, `pnpm eval:live`: text chat and fixture evaluation against a real model; spend tokens; exit 1 and 2 without a key

Operate:
- `pnpm contact:delete --contact-id <uuid> [--confirm]`: dry run unless `--confirm`; cannot be undone
- `pnpm spool:replay [--dir <path>]`: import the outage spool (default `var/spool`)
- `pnpm retention:purge [--confirm]`: dry run first; `--confirm` cannot be undone and refuses while spool records are not imported

Details: README "Commands" and "Environment variables"; procedures: `docs/runbooks/operations.md`.
```

---------------------------------------------------------------------------------------------------

## Section 8. Stage contracts
All nine `stages/NN_*/CONTEXT.md` contain Objective, Inputs, Process, Outputs, Verify, Approval, Failure Behavior (heading grep). No section is missing. Defects:
- No `## Loop` section anywhere (DOC-135).
- Inputs and Outputs are prose, not the standard's tables; Outputs name no schema or consumer (e.g. `06_verify:20` "Verdict file under `output/`").
- Dead input references (DOC-59, DOC-20).
- Template text not fitting this project (DOC-60).
- `01_discovery:20` puts the decision record in `docs/decisions/`; the actual record is `knowledge/decisions.md` (CONTEXT.md:13 names both).

---------------------------------------------------------------------------------------------------

## Not checked
- `pnpm check` end to end and the 3,490-test result (confirmed only 226 test files).
- Anything needing a login, key, network or PostgreSQL (`admin`, `admin:set-login`, `brain`, `chat`, `eval:live`, `retention:purge`, `contact:delete --confirm`, real `spool:replay`, `db:grant-runtime`, `pnpm secrets`, `pnpm audit --prod`).
- Lock-level claims in `database_roles.md:151-158` and PostgreSQL 15 to 17 behaviour of 0004/0005.
- Whether F-R2-08 is closed by wave 2 task 8.
- Line-level audit of `docs/research/`, `docs/superpowers/specs|plans/`; the untracked 2026-11-14 files.
- The rulebook and `~/.claude/CLAUDE.md` on the other machine.
- Exact allow-list size (63 or 72 words); the ledger's `Ruling:` lines (ledger absent).

Note on numbering: ids 65 to 68 and 127 are intentionally unused or non-findings; DOC-136 was added last.