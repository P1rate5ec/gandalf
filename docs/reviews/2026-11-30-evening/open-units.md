# Open units not in flight tonight (read-only inventory, 2026-11-30)

Base facts. origin/k1/kernel = 81d91d4f. It does NOT contain main (da2d1c7: F-04 approvals, UI-02 shell are on main; k1 has UI-02 only). Lanes phone*, m1, m2, td-fix* descend from k1; rd2 and the old lanes (reg, f03a, int2, f01*, d10, f04, k1fix, mainnext) do NOT (merge-base --is-ancestor says NO). Any unit needing F-04 (F-03a, UI-03, Q-66) must be cut from main merged with k1, or wait for the CTO's main/k1 reconciliation.
In flight, skipped: phone, phone-ios, phone-srv (phone-srv has an untracked act_judge_d149.test.ts), td-fix 86f83b60, td-fix-f7 85254b6a (2 modified test files uncommitted), m1 (done), m2 21b903cf, rd2 3432575e (RD-2 + D-137 speech path).
Parked, replaced by RD-2, not for dispatch: F-01 / F-01b / F-01c (D-128/129/132), D10 (D-131): their named limits FL-166..168, FL-170, FL-172 are RD-2's.

## Ranked (cheapest win first)

### 1. DOCS-1 scrub the throwaway DB address from docs (D-114)
- Lane: none; cut `lane/docs-d114` from origin/main. No tip yet.
- Exists: main review `docs/reviews/2026-11-30-main-review-48cf22f-da2d1c7.md` n-2: loopback host:port written in `docs/sessions/2026-11-25-lane-w1-f04.md` lines 7 and 114, plus older session files (grep `127.0.0.1:[0-9]+` in docs/sessions on origin/main finds 2026-11-22, 11-23, 11-14, 11-15 too). Nothing to test; a gate-style grep check.
- Left: replace each with "a throwaway local server (address not recorded)". Do not rewrite history.
- Risk: lighter (one role, docs only, but D-114 is a secrets-adjacent rule so a sonnet checker greps after).
- Conflicts: none with in-flight lanes (old session logs only). Hot file rule does not apply.
- Brief: In a new worktree under ~/Documents/gandalf-lanes/docs-d114 cut from origin/main, run `git grep -n -E "127\.0\.0\.1:[0-9]{4,5}|localhost:[0-9]{4,5}" -- docs knowledge`; for hits that name the throwaway PostgreSQL server (not the testdrive app ports 43xx, which are fine), replace the host:port with "(throwaway local server; address not recorded, D-114)". Keep every other word. Verify with the same grep (only app ports left), `pnpm docs:archive` unaffected, commit with explicit paths. Done: grep clean, diff is replacements only, no code touched. Sonnet.

### 2. TD-LOW test-day F-8, F-9, F-6 (receptionist polish, from `docs/sessions/2026-11-30-test-day.md`)
- Lane: none yet. Start AFTER td-fix merges (it edits the same prompt and topic files); cut from td-fix tip 86f83b60 or the merged k1.
- Exists: findings only. td-fix covers F-1 to F-5 and F-7. F-8: simulated messages and the website footer print the file's legal name "FICTIONAL - Birchline Builders (test drive only)" instead of `spoken_name`. F-9: a licence question looked up as two topics (`licensing_insurance`, `insurance`) so Unanswered shows two rows. F-6: lead plus "Estimate requested" task written on the first sentence, before read-back; `location_text` empty; "passed to the team" said early. Needs a ruling whether intended.
- Left: REDs, then a small build for F-8 and F-9; F-6 is a design ruling first (coordinator or Bobby).
- Risk: F-8, F-9 lighter (two roles). F-6 touches personal data capture: three roles if changed.
- Conflicts: td-fix files (business config topics, system prompt, tools lookup), td-fix-f7 (offer tools). Wait for td-fix.
- Brief: Worktree `~/Documents/gandalf-lanes/td-low` from the merged td-fix tip. Read the test-day file findings F-6, F-8, F-9, `config/business/`, the topic lookup tool and the website footer renderer. qa (sonnet) writes RED for F-8 (every customer-facing string uses spoken_name; legal name only in the legal footer line if one exists) and F-9 (one question looks up one topic, or the harvest dedupes by question); opus coder builds; F-6 is NOT built until the coordinator rules. Done: REDs frozen, green, `pnpm check:fast` clean, a fresh reviewer reads the diff.

### 3. REG-GREEN registry truth fix (automation registry, status data only)
- Lane/worktree: `~/Documents/gandalf-lanes/reg`, branch lane/w1-reg, tip d6eb4682 (pushed to origin), clean tree. Merge-base: NOT descended from k1; 65 commits ahead of k1 (old int2 base incl. parked F-01 work).
- Exists: audit `stages/03_plan/output/2026-11-29-registry-audit.md` (22 entries `not_built` are built or partly built: 20 built, 1 and 26 partly; 6 partly entries stale; the blocker is `OUTBOUND_BASE` in `src/domain/automations/needs.ts` still saying three DB fields are missing). RED tests committed: `tests/unit/automations/registry_status.test.ts` (441 lines, "red", count not stated) and a 8-line edit to `registry.test.ts`. GREEN not started.
- Left: re-cut the two test files and audit onto a fresh branch from k1 (cherry-pick the two commits 95da63f0, d6eb4682; do NOT merge lane/w1-reg, it carries 63 other commits), then change `src/domain/automations/needs.ts` and `registry.ts` (data only) until green.
- Risk: lighter (two roles: test already written by qa, implementer different, a reviewer). It only changes claims in a registry (invariant 9), no behaviour. FREEZE note: it touches the automations (campaign-adjacent) registry; it adds no feature, so I classify it NOT frozen, but the coordinator should confirm. If treated as frozen, drop it.
- Conflicts: none with in-flight lanes (m2 touches owner_offers and sha256 helper, not automations).
- Brief: New worktree `~/Documents/gandalf-lanes/reg2` from origin/k1/kernel (own `pnpm install --frozen-lockfile --offline`). Cherry-pick d6eb4682 and 95da63f0 from lane/w1-reg. Read the audit file sections 0 to 4, `src/domain/automations/registry.ts`, `needs.ts`, `schema.ts`. Run (lockf form) `lockf -k /tmp/gandalf-targeted.lock npx vitest run --maxWorkers=2 tests/unit/automations/registry.test.ts tests/unit/automations/registry_status.test.ts`; opus coder (never edits tests) makes registry_status green by re-pointing OUTBOUND_BASE to follow_up_queue / carrier_deliveries and updating the 28 entries per the audit. Done: both files green, `pnpm check:fast` clean, mutation on the status mapping, a different Opus reviewer. Commit with explicit paths.

### 4. D137-REDEEP receptionist registry scrub (FL-198 remainder)
- Lane: none. Cut from the merged rd2 or from m2 after both stop; `digitNormalForm` exists in `src/domain/safety/digit_normal_form.ts` (rd2 3432575e, byte-identical to m2 6448a5c3).
- Exists: FL-198 names it. `redactDeep` in `src/services/tool_invocations.ts:24` does not yet call `digitNormalForm`, so a card with an invisible separator can reach stored receptionist tool invocations. No REDs.
- Left: qa REDs per class (reuse the 44-red d137_separators and m2's d137_registry_scrub as templates), then wire the normaliser in `redactDeep` (and any other `CARD_DIGITS` user: grep).
- Risk: three roles (personal data, invariant 6). Opus for REDs, build, and review.
- Conflicts: rd2 owns `normalizeSpokenText` and `redactCardNumbers`; m2 owns `sha256_fields.ts`, `agent_redact.ts`. This unit touches only `tool_invocations.ts` and its tests. Wait until rd2 lands or at least until its `digit_normal_form.ts` is frozen, to avoid a rebase.
- Brief: Worktree `~/Documents/gandalf-lanes/d137-deep` from rd2 3432575e (or k1 after rd2 merges). Read D-137 in `knowledge/decisions.md`, FL-198/199 in m2's `docs/limitations.md`, `digit_normal_form.ts`, `src/services/tool_invocations.ts`, `tests/unit/redaction_v2/d137_separators.test.ts`. Opus test author: RED for every separator class between card digits in tool args and results going through `redactDeep` (fail closed on unnormalisable). Different Opus coder: wire it. Third Opus: security review. Done: REDs frozen then green, no vendor imports, `pnpm boundaries` 0, targeted vitest via lockf, review clean.

### 5. F-03a tasks and leads acted on from the page (no migration)
- Lane/worktree: `~/Documents/gandalf-lanes/f03a`, lane/w1-f03a, tip 101924b4, clean. NOT descended from k1; 61 commits ahead on the old int2 base (carries parked F-01). Not usable as is.
- Exists: plan `docs/superpowers/plans/2026-11-25-wave1-f03a-tasks-leads-plan.md` (10 Tasks, rulings C1..C10) with the 2026-11-29 coordinator rulings added (Q-65 yes: closed urgent stays closed; Q-66 yes but its own lane; Q-67 "Estimate sent today" stays), test-author map `stages/03_plan/output/2026-11-29-f03a-map.md`. NO RED tests committed (log has plan and map docs only).
- Left: rebase the plan docs onto main-next; REDs for: `task_acts.ts`, `lead_steps.ts`, `holds.ts`, 5 new POST routes (set both write-list counts to 18), urgent close page, hold page, Tasks and Leads page buttons; then build; then review.
- Risk: three roles (writes to the owner's task and lead state, personal data on leads, auth on five POST routes).
- Conflicts: `app.ts`, `pages.ts`, `places.ts`, `ui_preview.ts`, `page_claims.ts`, `tests/integration/http/support.ts`, `tests/unit/http/admin_auth.test.ts` (F-04's versions on main). In flight: none of the phone lanes touch the admin pages (phone-srv adds owner_agent pairing and `src/http`? check `git diff --stat` before dispatch); m2 touches `src/services/owner/` and owner tools; rd2 `src/domain/safety`. Low overlap. Uses `src/services/owner` is page-forbidden (plan C6 already says new functions). Not frozen (CRM, not resale/back office/campaign/website); the lead part overlaps with a "CRM" the client meeting will reshape: moderate value.
- Brief: New worktree `~/Documents/gandalf-lanes/f03a2` from origin/main merged with origin/k1/kernel (CTO must confirm base). Read `docs/superpowers/plans/2026-11-25-wave1-f03a-tasks-leads-plan.md`, the map, spec sections 2, 5, 9 (F-03a), 10, 12. Opus test author commits REDs for plan Tasks 1 to 7 following the map's items 1 to 19; Opus coder (a different one) builds; fresh Opus review incl. security (Origin hook, 401 then 403 ordering). Done: REDs red for the stated reason, all green, full acceptance, `pnpm boundaries` 0, new named limits appended to limitations.md.

### 6. Q-66 lift an unreadable STOP by hand (own lane, Bobby said yes)
- Lane: none. Follows F-03a (its hold page shows the hold and offers no button; Q-66 adds the button for a definite STOP whose address cannot be read).
- Exists: Bobby's answer (D-108..D-114 range, "Q-66 yes in its own lane"); open_questions row Q-66 and FL-123 open. `clearUncertainStop` (`owner_consent.ts:177`) only clears `stop_uncertain`; a definite STOP with `from_normal` null holds every follow-up with no way out. No design, no REDs.
- Left: short design (who may lift, what is recorded, does the lifted address get texted again, consent record kind), REDs, build, review.
- Risk: three roles (consent law, personal data, owner authority; a wrong lift sends to someone who opted out).
- Conflicts: F-03a pages and `src/services/office/holds.ts`; consent tables. No migration if the existing `owner_cleared_opt_out` kind suffices; if a new kind or column is needed it takes a migration slot, CTO ruling.
- Brief: After F-03a lands (or inside its last task), design note first (Opus, coordinator reviews), then REDs and build. Read FL-123, `src/services/owner_consent.ts`, `message_opt_outs` schema, the f03a map item 16, plan C2. Done: the design is ruled, REDs, build, security review, a test that a lifted address is still refused for an opt-out that has a readable address.

### 7. UI-03 Home: what needs you, each with its button
- Lane: none (an old rebuild/ui and lane/w1-ui02 c8b9a8fb exist under var/wt, UI-02 is already in k1 and main).
- Exists: plan row "UI-03 ... A made-up urgent call, approval and accepted estimate each show on Home with a working action"; FL-111 (every page's foot says "Sending: not known" except three; Home does not show the line); service `limit` of five from the F-02/UI-02 work (plan row C11). No REDs.
- Left: spec check, REDs, build.
- Risk: lighter, but if the buttons act (approve, close urgent) they reuse F-04 and F-03a acts: do NOT build actions twice. Two roles with a reviewer; three if it adds a new write.
- Conflicts: `places.ts`, `pages.ts`, `app.ts`, `view_*` files (same as F-03a). Must follow F-03a.
- Brief: After F-03a, worktree from main plus F-03a. Read UI-03 in `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md` and spec section 5; resolve FL-111 by having every page's foot read `readRunning` or by the Home-only line (a needs-ruling item). Done: seeded preview shows the three items with working actions, page-claims test passes, a real-browser walk is Bobby's.

### 8. F-03b Contacts (name, phone, email; migration 0020)
- Lane: none. Plan note: "its own short design before code", last in the wave.
- Risk: three roles (personal data, migration). Migration number by CTO ruling: `0019` is F-01's (parked); the phone plan also needs one. Collides with the phone app's tasks 4 to 7 and 10 on migrations; run only after that lane's number is ruled.
- Conflicts: migrations, `src/services/office`, leads. Depends on F-03a. FREEZE check: a contacts page is CRM, not back office; but a big step for a client whose business is unknown: lowest value now. Do not dispatch tonight.

## Not dispatchable
- FROZEN: m-2's "F-5" service-level refusal of a missing hash (campaign work, lead's ruling) and main review m-2 residual (campaign tools bypass the hash); FL-192 and FL-193 (campaign subject/template words and the change-words box mark); the "campaign yes shows the words" tail; anything resale (Resale CRM screens), invoices, price book, suppliers, website footer features. F-8's footer change is a copy fix only, not a website feature.
- Parked by rule (D-128, D-131, D-132): F-01 / F-01b / F-01c, D10; their limits FL-166..168, FL-170, FL-172 belong to RD-2.
- Follow-ups inside in-flight lanes: FL-194..FL-197 (td-fix free guard, named limits), FL-198 speech-path adoption and FL-199 lost combining marks (m2/rd2), RD-2's FL renumber after m-1 (FL-183/184 clash), m-2 note "hash in a specialist's brief is cut because dispatch scrubs its arguments first".
- Bobby only: Bobby's test day (`docs/runbooks/test_day.md`) sections not done: CRM screens (his login), the owner assistant section 5, anything voice, `pnpm admin:set-login`, model key, Codemagic, Apple, push/merge approvals.
- Coordinator chores (not units): stop and delete the old throwaway PostgreSQL in the old scratchpad, `git worktree prune` for old scratchpad worktrees; main vs k1/kernel are diverged (main da2d1c7 not in k1): the CTO must rule the reconciliation merge, then reg/f03a/UI-03 can start.
