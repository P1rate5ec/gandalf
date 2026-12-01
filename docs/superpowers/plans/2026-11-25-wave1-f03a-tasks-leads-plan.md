# F-03a: tasks and leads, acted on from the page — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can finish, cancel and add a task, close an emergency on a second page, resolve a "may be a STOP" hold, and move a lead one step, from the page; a stale or second click never changes anything.

**Architecture:** Two new services, `src/services/office/task_acts.ts` and `lead_steps.ts`, each act one transaction under row locks, comparing the `updated_at` the form was shown. Holds have their own service, `holds.ts`, because Done on a hold is not enough (FL-106). Pages are plain forms; F-04's Origin hook guards every write.

**Tech Stack:** TypeScript on Node 26, Fastify, zod, drizzle-orm 0.45 (PGlite in tests, PostgreSQL in `tests/postgres`), vitest 5. No new package. No script on any page. **No migration.**

**Spec:** `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md`, sections 2, 5 (urgent; what Home will call), 9 F-03a, 10, 12 (Q5). Finding: FL-106.

Status: plan only. Nothing here was built or run. Names were read on `lane/w1-ui02` at `3f615e6` and `lane/w1-f02` at `f072a5b`. The lane starts from both merged **and** from Task 1 of the F-04 plan (the Origin hook, `OWN_ORIGIN` in `tests/integration/http/support.ts`). It needs nothing else of F-04 and can run beside it; both add lines to `places.ts`, `pages.ts`, `app.ts`, `ui_preview.ts` and the POST list in `admin_auth.test.ts`, so the second to merge takes both.

## Roles

| Step mark | Who | Rule |
|---|---|---|
| **[T]** | Test author (opus) | Writes the red tests of Tasks 1 to 7, one commit per task, before that task's code. Sees them fail for the stated reason |
| **[I]** | A different implementer (opus) | Source only. Changes no test; a test it believes wrong goes back to the test author |
| **[R]** | Independent security reviewer (opus) | Wrote none of it. Task 8 |

## Global Constraints

- Tasks: "Done and Cancel (the machine has no way back from either, so there is no Reopen; 'Add a task' covers it)."
- Urgent: "'Done' on one opens a plain second page ('Close this urgent item?'); its yes acknowledges and closes in one transaction." "Urgent means an unacknowledged alert or an open urgent task (either can exist alone)." Cancel is not offered on an urgent task.
- Leads: "one button per single step the machine allows the owner; a refusal says which detail is missing and raises no task. 'Quoted' is not a button: it comes from a sent estimate (Q5)."
- "Every form carries the row's `updated_at`; a stale one is refused and shown again." A second click says "Already done", "Already cancelled", "Already closed" or "Already moved" and writes nothing: no second row, no second audit row.
- Order of checks: the row exists; its status (already answered); its `updated_at` (stale); the act.
- Every write: same-origin POST (F-04's hook), strict schema, service function, audit row, 303. A refusal writes nothing.
- The office database role never writes `owner_agent_*`. `src/http/admin` imports only services, domain, config, itself and ports; `src/services/office` and `src/http/admin` never import `src/services/owner`. `pnpm boundaries` passes with no rule changed.
- Audit rows name ids, kinds and states, never a person's words.
- No engine rule, trigger, template or switch changes, with one exception that waits for a ruling (Task 6, C4).
- The emergency and opt-out rules are safety: nothing here lifts a hold except the owner's own "It was not a stop" about one named message, and nothing here acknowledges an emergency except the second page's yes.
- Words pass `BANNED_WORDS` and `page_claims.ts`. Simulation only; no sign-in by an agent. `pnpm check` is the gate; `pnpm test:pg` proves the races.

## Review Focus

1. **One emergency, several records:** the task, the alert, the engine's own `owner_acknowledged` event, a second urgent task under the key `claim:owner_alert:subject:<call id>`; any may exist without the others (Task 3).
2. **A task the engine touches while the owner reads:** `raiseFollowUpTask` updates only the key row; a call's repeat updates title and `updated_at` (Tasks 1, 2).
3. **A hold with no person behind it:** a stranger's message, an unreadable address, a contact erased since (Task 4).
4. **A lead changed elsewhere in the same second:** a sent estimate moves it to quoted, a call fills its location, the Assistant moves it (Tasks 5, 7).
5. **A form sent twice by a slow phone, or kept open overnight,** for every act here, "Add a task" included (Tasks 2 to 5).

## File structure

| File | Responsibility |
|---|---|
| Create `src/services/office/act_common.ts` | `ActRefusal`, `ActResult`, the staleness check |
| Create `src/services/office/task_acts.ts` | Done, Cancel, Add a task |
| Create `src/services/office/urgent_close.ts` | The second page's facts; the one closing transaction |
| Create `src/services/office/holds.ts` | What holds, and the two answers that resolve it |
| Create `src/services/office/lead_steps.ts` | One step of one lead |
| Create `src/http/admin/routes_tasks.ts`, `task_actions.ts`, `view_tasks.ts` | Pages and answers |
| Modify `src/services/inspection.ts` | `TaskRow` gains `updated_at`, `due_at`, `hold_reason`; `LeadRow` gains `updated_at` |
| Modify `src/http/admin/app.ts`, `pages.ts`, `view_lists.ts`, `src/cli/ui_preview.ts` | Routes, buttons, preview pages |
| Modify `src/services/follow_ups/builders_calls.ts` | Task 6, only if ruled yes |

## Contradictions found, with the ruling this plan builds

| # | The design or a finding says | The code says | Ruling |
|---|---|---|---|
| C1 | F-03a "must handle Done on these" (FL-106) | `clearUncertainStop` has **no caller** in the product: no page, tool or command. Today an owner cannot clear a hold at all, and a closed task comes back on the next pass | On `opt_out_uncertain` and `opt_out_unattributed` tasks Done is replaced by "Settle this", a page with the message and two answers (Task 4). FL-106 closes for these |
| C2 | Same | Clearing is allowed only for `stop_uncertain`. A definite STOP from an address that cannot be read (`from_normal` null) holds **every** follow-up and nothing can clear it | Not changed here: lifting a definite STOP is a safety rule. The page says what it is and offers no button; Cancel and Done are not offered either (it would come back). **Question for Bobby**, B1. FL-123 |
| C3 | Same | `owner_alert_skipped` and `claim_refused` tasks also come back while their cause stands | Done works; beside it "It comes back while the cause stands." FL-106 stays open for these two, with C4 |
| C4 | The yes "acknowledges and closes" | After an acknowledgement the engine still plans the next alert of that call for 24 hours, skips it as stopped, and raises an **urgent** task for the skip (`claim:owner_alert:...`); closed, it returns within a minute | Ruling asked of the coordinator. Recommended: Task 6, the `ownerAlert` builder makes no draft for a call with an `owner_acknowledged` event. If refused: drop Task 6 and say on the second page "It may come back today while alerts for this call are on." |
| C5 | One acknowledgement | There are two: `owner_alerts.acknowledged_at` stops the delivery's chase; an `owner_acknowledged` row in `follow_up_owner_events` stops the engine's alert | The yes records both, the second only if none exists for that call (`acknowledgeUrgentCall` would add one per click) |
| C6 | The acts exist as services | `completeOwnerTask` and `acknowledgeOwnerAlert` are under `src/services/owner`, which the pages may not import, and neither closes both in one transaction | New functions in `src/services/office`; the owner's agent keeps its own. Same audit action names |
| C7 | One step; a refusal raises no task | `advanceLead` walks several steps and raises "Inquiry details missing" | New `stepLead`. `advanceLead` is untouched |
| C8 | "Only a sent estimate" marks a lead quoted (Q5) | The button "Estimate sent today" on `/follow-ups` (`recordEstimateSent`) moves a lead to quoted with no estimate on file | Not removed here: it also starts the quote reminders for an estimate sent outside the product. **Question for Bobby**, B2 |
| C9 | A step button for each single step | `qualified → estimate_scheduled` needs no appointment on record, and `quoted → won` no accepted estimate | Built as designed; the machine allows the owner both. Words: "Estimate visit booked", "Won" |
| C10 | Two clicks on "Add a task" | No idempotency column, and no migration is allowed | The form carries a fresh id made as the page is made, used as the task's own id; the second insert does nothing |

---

### Task 1: The rows the forms need, and one staleness rule

**Files:** Create `src/services/office/act_common.ts`; modify `src/services/inspection.ts`; Test: create `tests/integration/office/act_rows.test.ts`, `tests/unit/office/act_common.test.ts`

**Interfaces — Produces:**
```ts
// act_common.ts
export type ActRefusal =
	| { readonly code: "not_found" }
	| { readonly code: "already"; readonly state: string }          // done, cancelled, closed, or the lead's status
	| { readonly code: "stale" }
	| { readonly code: "not_allowed"; readonly message: string };
export type ActResult<T> = Result<T, ActRefusal>;
export function isStale(row: { updatedAt: Date }, seen_ms: number): boolean; // row.updatedAt.getTime() !== seen_ms
// inspection.ts: TaskRow + readonly updated_at: Date; due_at: Date | null; hold_reason: string | null  (followUpTaskKeys.reason by task id, left join)
// inspection.ts: LeadRow + readonly updated_at: Date
```
- [ ] **Step 1 [T]: red tests**
```ts
test("a moment is compared whole: one millisecond either way is stale, so is a number that is none", () => {
	const row = { updatedAt: new Date(1_900_000_000_123) };
	expect(isStale(row, 1_900_000_000_123)).toBe(false);
	for (const seen of [1_900_000_000_122, 1_900_000_000_124, Number.NaN, 0]) expect(isStale(row, seen)).toBe(true);
});
test("a task row says when it last changed, when it is due and why the engine holds", async () => {
	// the world of runner.test.ts, "an uncertain STOP holds the contact": one task by raiseFollowUpTask, one by upsertTaskForCall with due_at
	const rows = await listTaskRows(w.deps);
	expect(rows.find((r) => r.kind === "follow_up")).toMatchObject({ hold_reason: "opt_out_uncertain", due_at: null });
	expect(rows.find((r) => r.kind === "callback")).toMatchObject({ hold_reason: null, due_at: due, updated_at: w.now() });
	expect(rows).toHaveLength(2); // the join never doubles a row
});
test("a value read twice through the reader is the same moment", …); // default now() has microseconds: getTime() equal on both reads
```
Run `pnpm vitest run tests/integration/office/act_rows.test.ts tests/unit/office/act_common.test.ts`; expected FAIL: module and fields missing. Commit `test: rows carry the moment they last changed (red)`.
- [ ] **Step 2 [I]: implement.** PASS, and `tests/integration/http` still passes. Commit `feat: task and lead rows carry updated_at`.

### Task 2: Done, Cancel, Add a task

**Files:** Create `src/services/office/task_acts.ts`; Test: create `tests/integration/office/task_acts.test.ts`

**Interfaces — Consumes:** `canTransitionTask`, `inTransaction`, `recordAudit`, `endOfDay` (`office/days.ts`), `redactCardNumbers`. **Produces:**
```ts
export const HOLD_REASONS = ["opt_out_uncertain", "opt_out_unattributed"] as const;   // settled in holds.ts, never by Done or Cancel
export function finishTask(deps: ServiceDeps, input: { task_id: string; seen_ms: number }): Promise<ActResult<{ task_id: string }>>;
export function cancelTask(deps: ServiceDeps, input: { task_id: string; seen_ms: number }): Promise<ActResult<{ task_id: string }>>;
export function addTask(deps: ServiceDeps, input: { form_id: string; kind: "callback" | "follow_up"; title: string; body: string; due_on: string }): Promise<ActResult<{ task_id: string }>>;
```
Both acts: `select ... for update` on the task; urgent → `not_allowed`, "Close an urgent item on its own page."; a hold reason → `not_allowed`, "Settle this first."; audit `task_completed` / `task_cancelled`, actor owner, data kind only. `addTask`: title trimmed 1 to 200, body to 2,000, card numbers refused ("Leave out card numbers."), `due_on` empty or a day; with no time zone set a day is refused ("Set the time zone first."); id = `form_id` (a uuid) with `onConflictDoNothing`; a taken id → `already`, state `added`, nothing overwritten; audit `task_created`.
- [ ] **Step 1 [T]: red tests**
```ts
test.each([["finishTask", "done", "task_completed"], ["cancelTask", "cancelled", "task_cancelled"]] as const)("%s from open and from in progress; twice writes once", async (name, state, action) => {
	for (const status of ["open", "in_progress"] as const) {
		const t = await task({ status });
		expect((await acts[name](deps, seen(t))).ok).toBe(true);
		expect(await acts[name](deps, seen(t))).toEqual({ ok: false, error: { code: "already", state } });   // not "stale": the status is asked first
	}
	expect(await auditRows(deps.db, action)).toHaveLength(2);
});
test("Cancel after Done says already done, Done after Cancel says already cancelled", …);
test("changed since it was shown: stale, and the row is as it was", async () => {
	const t = await task({});
	deps.clock.advance(1000);
	await upsertTaskForCall(deps, t.callId, { kind: "callback", title: "Newer" });
	expect(await finishTask(deps, seen(t))).toEqual({ ok: false, error: { code: "stale" } });
	expect((await row(t.id)).status).toBe("open");
});
test("an urgent task and a hold are refused by both acts", …); // not_allowed, nothing written
test.each(["", "x", "00000000-0000-4000-8000-00000000000g"])("task id %s: not found", …);
test("Add a task: one row, the second click of the same form adds none and says added", …);
test("Add a task with the id of someone else's task changes nothing of it", …);
test.each([["", "title"], ["x".repeat(201), "title"], [`Card ${TEST_CARD}`, "card"]])("%s is refused", …);
test("a due day is the end of that day in the business's zone; without a zone it is refused; 2030-02-31 is refused", …);
test("the audit rows hold no word of the title or body", …);
```
Run that file; expected FAIL: module missing. Commit `test: finish, cancel and add a task (red)`.
- [ ] **Step 2 [I]: implement.** PASS. Commit `feat: finish, cancel and add a task`.

### Task 3: Closing an emergency

**Files:** Create `src/services/office/urgent_close.ts`; Test: create `tests/integration/office/urgent_close.test.ts`

**Interfaces — Consumes:** `lockCall`, `ownerAlerts`, `followUpOwnerEvents`, `followUpTaskKeys`, `canTransitionTask`. **Produces:**
```ts
export type UrgentRef = { readonly kind: "task" | "alert"; readonly id: string };
export interface UrgentItem { readonly ref: UrgentRef; readonly seen_ms: number; readonly call_id: string | null; readonly task_open: boolean;
	readonly title: string; readonly body: string | null; readonly alerts_waiting: number; readonly created_at: Date; readonly contact_name: string | null; readonly phone: string | null }
export function getUrgent(deps: ServiceDeps, ref: UrgentRef): Promise<UrgentItem | undefined>;     // undefined: not urgent, or not there
export function listUrgent(deps: ServiceDeps): Promise<UrgentItem[]>;                               // for Home: open urgent tasks, and alerts not acknowledged whose task is closed; oldest first, 50
export function closeUrgent(deps: ServiceDeps, input: { ref: UrgentRef; seen_ms: number }): Promise<ActResult<{ call_id: string | null }>>;
```
The call id is the task's, else the alert's, else the uuid at the end of a `claim:owner_alert:subject:<uuid>` key when that call exists. One transaction, in this order: lock the call (when there is one), lock the task, lock its alerts; status, then staleness (of the row `ref` names); acknowledge every unacknowledged alert of that task or call (`by` "owner", audit `owner_alert_acknowledged` each); insert one `owner_acknowledged` event if that call has none (audit `urgent_call_acknowledged`); task to done when open (audit `task_completed`); also done: any other open urgent task whose key is `claim:owner_alert:subject:<this call>`. Other urgent tasks stay open. Nothing open and nothing waiting: `already`, state `closed`.
- [ ] **Step 1 [T]: red tests**
```ts
test("task, alert and event: all three in one yes; a second yes writes nothing", async () => {
	const call_id = await urgentCall();                                   // raiseUrgent
	const [item] = await listUrgent(deps);
	expect(item).toMatchObject({ call_id, task_open: true, alerts_waiting: 1 });
	expect((await closeUrgent(deps, item)).ok).toBe(true);
	expect(await deps.db.select().from(ownerAlerts)).toMatchObject([{ acknowledgedBy: "owner", acknowledgedAt: deps.clock.now() }]);
	expect(await deps.db.select().from(followUpOwnerEvents)).toMatchObject([{ kind: "owner_acknowledged", sourceId: call_id }]);
	expect((await taskRow()).status).toBe("done");
	const before = await checksumAllTables(deps);
	expect(await closeUrgent(deps, item)).toEqual({ ok: false, error: { code: "already", state: "closed" } });
	expect(await checksumAllTables(deps)).toEqual(before);
	expect(await listUrgent(deps)).toEqual([]);
});
test("an alert whose task is closed is still urgent and can be closed by the alert", …);
test("an urgent task whose alert was acknowledged elsewhere closes; the first acknowledgement stands", …); // acknowledgedBy unchanged
test("an urgent task of the engine (no call on the row) finds its call by its key and records the event", …);
test("a key that names no call, or is no uuid: the task closes, no event, no throw", …);
test("the call was acknowledged on /follow-ups before: no second event", …); // acknowledgeUrgentCall first
test("stale (a second report changed the task): refused, and nothing is acknowledged", …);
test("a task that is not urgent is not closed here", …); // not_found
test("a failure part way leaves nothing: the insert of the event throws", …); // a deps whose ids.uuid throws: task open, alert unacknowledged
test("the delivery's chase and the engine's alert both stop", …); // the judge of tests/integration/delivery for the alert; follow-up world for attempt-2
```
Run that file; expected FAIL: module missing. Commit `test: an emergency is closed in one yes (red)`.
- [ ] **Step 2 [I]: implement.** PASS, with `tests/integration/delivery` and `tests/integration/follow_ups`. Commit `feat: closing an emergency acknowledges and closes together`.

### Task 4: Settling a hold (FL-106)

**Files:** Create `src/services/office/holds.ts`; Test: create `tests/integration/office/holds.test.ts`

**Interfaces — Consumes:** `clearUncertainStop`, `consoleOptOut` (called with the transaction's deps), `inboundMessages`, `messageOptOuts`, `followUpTaskKeys`, `normaliseAddress` (`src/domain/automations/engine/claim_normalise.ts`); read `src/services/follow_ups/facts.ts` first, which is how the engine picks these messages. **Produces:**
```ts
export interface HoldMessage { readonly id: string; readonly body: string; readonly from: string; readonly channel: "sms" | "email"; readonly received_at: Date; readonly can_clear: boolean }
export interface Hold { readonly task_id: string; readonly seen_ms: number; readonly contact_id: string | null; readonly contact_name: string | null;
	readonly messages: readonly HoldMessage[]; readonly can_stop: readonly ("sms" | "email")[] }
export function getHold(deps: ServiceDeps, task_id: string): Promise<Hold | undefined>; // undefined: not an open hold task
export function clearHoldMessage(deps: ServiceDeps, input: { task_id: string; seen_ms: number; message_id: string }): Promise<ActResult<{ closed: number }>>;
export function stopMessagesTo(deps: ServiceDeps, input: { task_id: string; seen_ms: number; channel: "sms" | "email" }): Promise<ActResult<{ closed: number }>>;
```
A standing message is one the engine would hold for: classification `stop_uncertain`, or `stop` with `from_normal` null; not named by an `owner_cleared_opt_out`; no later `opt_in` or opt-out for its address. Which ones a task is about: an unattributed task's key ends with the message id (`claim:unattributed:event:<id>`, `inbound:unreadable:<id>`); an uncertain task's are those of its contact (by `contact_id` or either address), or, with no contact, all standing ones from people not on file. `can_clear` is false for a definite STOP (C2). Clearing locks the task, then the inbound message `for update`, and refuses one that no longer stands (`already`, "cleared"). When the last standing message of a task is settled, that task and every other open hold task of the same contact (one per trigger) become done in the same transaction (audit `task_completed`, data kind and reason). `stopMessagesTo` needs a contact with that address (`can_stop` lists the channels); after it the engine's skip is a definite opt-out, which raises no task.
- [ ] **Step 1 [T]: red tests** (world of `runner.test.ts`: `reviewWorld`, `dueJob`, `text`, copied into `tests/integration/follow_ups/support.ts` by the test author)
```ts
test("It was not a stop: the hold is lifted, the task is done, the next pass sends and raises nothing", async () => {
	const hold = await heldWorld("can you stop by friday?");
	expect(hold.messages).toMatchObject([{ body: "can you stop by friday?", can_clear: true }]);
	expect(await clearHoldMessage(w.deps, { ...hold, message_id: hold.messages[0].id })).toEqual({ ok: true, value: { closed: 1 } });
	await w.run(); await w.run();
	expect((await ownerTasks(w)).filter((t) => t.status === "open")).toEqual([]);
	expect(await outbox(w)).toHaveLength(1);
});
test("Stop messages to them: nothing goes, the task does not come back in ten passes", …);
test("two uncertain messages: clearing one closes nothing and the hold stands; clearing the second closes", …);
test("two functions hold the same person: two tasks, one settlement closes both", …);
test("two clicks: one owner_cleared_opt_out; the second says already", …);
test("a message that is not this task's, a plain message, another person's: not_found, nothing written", …);
test("a definite STOP from an unreadable address: shown, can_clear false, clearing refused, the hold stands", …);
test("an uncertain message from an unreadable address: cleared, its task done, sends go on", …);
test("a stranger: the message is shown, can_stop is empty", …);
test("a STOP proper arrived meanwhile: clearing the older message lifts nothing", async () => { … expect(await outbox(w)).toEqual([]); });
test("the contact was erased since: no words, no throw, not_found on answers", …);
test("Done and Cancel stay refused on it", …); // finishTask, cancelTask → not_allowed
```
Run that file; expected FAIL: module missing. Commit `test: a held stop is settled, not just closed (red)`.
- [ ] **Step 2 [I]: implement.** PASS, and all of `tests/integration/follow_ups` unchanged. Commit `feat: a hold can be settled from the page (FL-106)`.

### Task 5: One step of one lead

**Files:** Create `src/services/office/lead_steps.ts`; Test: create `tests/integration/office/lead_steps.test.ts`, `tests/unit/office/lead_step_words.test.ts`

**Interfaces — Consumes:** `allowedNextLeadStatuses(status, "owner")`, `canTransitionLead`, `missingToEnterLeadStatus`, `lockCall`. **Produces:**
```ts
export type StepTo = Exclude<LeadStatus, "quoted">;
export function stepsFor(status: LeadStatus): readonly { to: StepTo; label: string }[]; // pure; the machine's own list without quoted
export function stepLead(deps: ServiceDeps, input: { lead_id: string; to: StepTo; seen_ms: number }): Promise<ActResult<{ from: LeadStatus; to: LeadStatus }>>;
```
Labels: contacted "Contacted", qualified "Qualified", estimate_scheduled "Estimate visit booked", won "Won", lost "Lost", new "Reopen". `stepLead` locks the call's row first, then the lead, as `advanceLeadInTx` does. Already at `to`: `already` with that status (asked before staleness). Not an allowed single step, or `quoted`: `not_allowed`, "This lead cannot be moved there now." Missing details: `not_allowed`, "Add where the work is first." / "Add when they want it first." / "Add where the work is and when they want it first." No task, no audit row on a refusal. Success: status, `updatedAt`, audit `lead_status_changed` with `{from, to, path: [from, to]}`.
- [ ] **Step 1 [T]: red tests**
```ts
const EXPECTED: Record<LeadStatus, string[]> = { new: ["contacted", "qualified", "lost"], contacted: ["qualified", "lost"], qualified: ["estimate_scheduled", "lost"],
	estimate_scheduled: ["qualified", "lost"], quoted: ["qualified", "won", "lost"], won: [], lost: ["new"] };
test.each(Object.entries(EXPECTED))("%s offers exactly %j", (from, to) => { expect(stepsFor(from as LeadStatus).map((s) => s.to).sort()).toEqual([...to].sort()); });
test("every pair of statuses: exactly the offered ones move, every other writes nothing", …); // 7 × 7, quoted as `to` sent past the type
test("missing place, missing time, both: named, no task, no audit row, not moved", async () => {
	const lead = await leadWith({ locationText: null, timingText: null });
	expect(await stepLead(deps, { lead_id: lead.id, to: "qualified", seen_ms: lead.updatedAt.getTime() }))
		.toEqual({ ok: false, error: { code: "not_allowed", message: "Add where the work is and when they want it first." } });
	expect(await deps.db.select().from(tasks)).toEqual([]);
	expect(await auditActions(deps.db)).not.toContain("lead_transition_refused");
});
test("two clicks: one move, one audit row, the second says already", …);
test("a sent estimate moved it to quoted meanwhile: stale, it stays quoted", …); // releaseAll after sendEstimate
test("a call filled in its place meanwhile: stale", …); // upsertLeadForCall
test("lost, reopened: the details stay", …);
test("a product lead needs no place or time", …);
```
Run both; expected FAIL: module missing. Commit `test: one step of one lead (red)`.
- [ ] **Step 2 [I]: implement.** PASS. Commit `feat: a lead moves one step at a time`.

### Task 6: An acknowledged emergency makes no new alert (only if C4 is ruled yes)

**Files:** Modify `src/services/follow_ups/builders_calls.ts` (`ownerAlert`); Test: modify `tests/integration/follow_ups/quotes.test.ts` (group "10: the owner's emergency alert")
- [ ] **Step 1 [T]: red tests**
```ts
test("after the yes nothing is planned for that call: no alert and no task, for a day", async () => {
	// the world of "at once, in quiet hours, then repeated"; first alert out, then:
	await must(acknowledgeUrgentCall(w.deps, { call_id: id }));
	for (let i = 0; i < 20; i++) { w.advance(11 * MINUTE); await w.run(); }
	expect(await outbox(w)).toHaveLength(1);
	expect(await ownerTasks(w)).toEqual([]);
});
test("another call's alert still goes; a call not acknowledged still repeats", …);
test("an alert queued before the yes is closed, once, and nothing is raised each pass", …); // at most one task
```
Run it; expected FAIL: a task "Emergency alert was not sent". Commit `test: an acknowledged emergency is quiet (red)`.
- [ ] **Step 2 [I]:** leave out calls named by an `owner_acknowledged` event (`sourceId`). Every existing test of the group passes unchanged; one that expects a task for a stopped alert at engine level (`claim_owner_alert`) is domain and is not touched. Commit `fix: an acknowledged emergency makes no new alert`.

### Task 7: The pages

**Files:** Create `src/http/admin/routes_tasks.ts`, `task_actions.ts`, `view_tasks.ts`; modify `app.ts`, `pages.ts`, `view_lists.ts`, `src/cli/ui_preview.ts`; Test: create `tests/integration/http/admin_tasks.test.ts`; modify `admin_auth.test.ts` (five POST routes more), the preview test's list

| Route | Fields (strict, all required) | Calls |
|---|---|---|
| GET `/tasks`, `/leads` | | buttons per row; "Add a task" in a details block |
| POST `/tasks/add` | `form_id`, `kind`, `title`, `body`, `due_on` (may be empty) | `addTask` |
| POST `/tasks/:id/:answer` (`done`, `cancel`) | `seen`, `from` | `finishTask`, `cancelTask` |
| GET `/urgent/:kind/:id`; POST `/urgent/:kind/:id/close` (`task`, `alert`) | `seen`, `from` | `getUrgent`; `closeUrgent` |
| GET `/tasks/:id/hold`; POST `/tasks/:id/hold/:answer` (`clear`, `stop`) | `seen`, and `message_id` or `channel` | `getHold`; `clearHoldMessage`, `stopMessagesTo` |
| POST `/leads/:id/step` | `to`, `seen`, `from` | `stepLead` |

`seen` is `updated_at` in ms, 13 digits. `from` is `home`, `tasks` or `leads` and decides the 303 target; no address from a form is followed. `to` is the enum without `quoted`: anything else 422. Answers: ok 303; `already` 409 "Already done.", "Already cancelled.", "Already closed.", "Already added.", "Already moved."; `stale` 409, the same list or page again with "This changed since you saw it. Look again."; `not_allowed` 422 with its words; `not_found` 404. POST done on an urgent task: 409 and the second page itself. Words: the urgent row's Done is a link "Done" to `/urgent/task/<id>`; the page: "Close this urgent item?", what it is, who, when, "Yes, close it" and a link back. A hold's row has "Settle this"; its page shows the message as the person's own words (`said`), "It was not a stop", "Stop messages to them", and with `can_clear` false "This was a stop. Its sender cannot be read, so it stays." Rows whose reason comes back (C3): "It comes back while the cause stands." `/tasks` and `/leads` show newest state; done rows have no buttons. A failed read of the list keeps today's behaviour.
- [ ] **Step 1 [T]: red tests** (`watchWords(8)`, `OWN_ORIGIN`)
```ts
test("every act: a double submit writes once and says so; a stale form is refused and shown again", async () => {
	for (const act of ACTS) {                       // done, cancel, close by task, close by alert, clear, stop, step, add
		const form = await act.form();
		expect((await post(act.url, form)).statusCode, act.name).toBe(303);
		const after = await checksumAllTables(deps);
		const again = await post(act.url, form);
		expect([again.statusCode, /Already/.test(again.body)], act.name).toEqual([409, true]);
		expect(await checksumAllTables(deps), act.name).toEqual(after);
	}
	for (const act of STALE_ACTS) { … expect(stale.statusCode).toBe(409); expect(stale.body).toContain("This changed since you saw it. Look again."); }
});
test("an urgent row has no Done form and no Cancel; its Done link opens the second page; a direct post shows that page and writes nothing", …);
test("no page has a button named quoted, and to=quoted is 422", …);
test("a won lead has no button; a lost one has only Reopen", …);
test("fields missing, added, doubled or malformed: 422, nothing written", …); // each route
test.each(["//evil.example", "https://evil.example", "/calls", ""])("from %s is refused", …);
test("a title, body, message and name with markup are shown as text; a 2,000 character body keeps the page usable", …);
test("GET pages of something gone, done or not urgent: 404, no form", …);
test("each act leaves one audit row by the owner with no person's words", …);
```
Run `pnpm vitest run tests/integration/http/admin_tasks.test.ts`; expected FAIL: 404. Commit `test: tasks and leads acted on from the page (red)`.
- [ ] **Step 2 [I]: implement.** Run `tests/integration/http`, `tests/unit/http`, `tests/integration/cli`, `pnpm boundaries`; PASS. Commit `feat: tasks and leads from the page`.
- [ ] **Step 3 [I]: read the screenshots** of `/tasks`, `/leads`, the urgent page and the hold page, light and dark, 390 and 1440; contrast test passes.

### Task 8: Real connections, documents, gate, security review

**Files:** Create `tests/postgres/tasks_leads_race.pgtest.ts` (office grants as in `deliver_approve_role.pgtest.ts`)
- [ ] **Step 1 [T]:** as the office role every act of Tasks 2 to 5 works (a `for update` on `inbound_messages` and `owner_alerts` included); eight Done at once: one ok, seven already, one audit row; Done against Cancel: one; `closeUrgent` against `raiseUrgent` for the same call: no deadlock, and a new emergency is never closed unseen; `closeUrgent` by task against by alert: one event; `stepLead` against `advanceLead` from a call: no deadlock, one outcome; eight clears of one message: one `owner_cleared_opt_out`; eight adds of one form: one task. Run `pnpm test:pg tests/postgres/tasks_leads_race.pgtest.ts`. Commit `test: tasks and leads under real connections`.
- [ ] **Step 2 [I]:** `docs/limitations.md`: FL-106 (closed for holds; open for C3, or closed for the alert with Task 6), the next free numbers for C2 and C8; check the number first, F-04 takes FL-120 to FL-122. `docs/runbooks/operations.md`: settling a hold; closing an emergency. Session log. Commit by explicit path.
- [ ] **Step 3 [I]: gate.** `pnpm check`, then `pnpm test:pg`; counts in the session log.
- [ ] **Step 4 [R]: review** against "Review Focus", by breaking each: drop the staleness check, one lock, the event insert, the standing-message filter, the `quoted` exclusion; each must turn a test red. Report to `stages/07_review/output/`. State claimed: implemented and tested in simulation; Bobby's signed-in walk stays his.

## For Bobby

- **B1.** A clear STOP from a sender whose address cannot be read holds every follow-up, and nothing can lift it today. May the owner lift one by hand, after seeing it? Recommended: yes, on its own page, with the words "I know who this was and have stopped messages to them", in its own lane.
- **B2.** "Estimate sent today" marks a lead quoted with no estimate on file, against Q5. Keep it for estimates sent outside the product, or remove it? Recommended: keep until estimates are used for real, then remove.

## Self-review

Coverage: Done, Cancel, no Reopen (2, 7); Add a task (2, 7); urgent second page, one transaction, either record alone (3, 7); lead steps, refusal names the detail, no task, no quoted (5, 7); `updated_at` staleness and shown again (1 to 5, 7); FL-106 (4, C1 to C4); office role and races (8). Home (UI-03) calls `listUrgent`, `getUrgent`, `finishTask` with `from=home`. No migration was found to be needed. Types are used as first declared. `…` in a test list stands for a body whose assertion is stated in its title or beside it; the test author writes it out.

## Coordinator's rulings (2026-11-25; these govern)

- C4 (Task 6): not ruled by the coordinator. The design's non-goals say no change to the 30 functions, and this one is a safety alert: Bobby's (Q-65).
  Build Tasks 1 to 5, 7 and 8 without it; until he says yes the page says the engine may raise the emergency again.
- B1 and B2 are Bobby's (Q-66, Q-67). Nothing is built for either. The rest stands as recommended.

## Coordinator's rulings (orch-gandalf, 2026-11-29; these govern over the earlier blocks where they differ)

- The lane starts from `lane/w1-int2` (`bbe86ca`: `main` with F-04 and F-01 merged), not from `lane/w1-ui02` and `lane/w1-f02`.
- Q-65 yes (D-111): Task 6 is in this lane; once the owner closes an urgent item the follow-up engine does not raise it again.
  Q-66 yes, in its own lane (D-111): B1 is not built here; the hold stays shown with no button; FL-123 stays open for that lane.
  Q-67 (D-111): "Estimate sent today" stays; the red test "no page has a button named quoted" leaves that button in place.
- Every name, file, route and FL number in this plan is read as corrected by the test author's map,
  `stages/03_plan/output/2026-11-29-f03a-map.md` (sections "What the plan must say instead" and "RED tests"). Its RED list is the one built.
  FL numbers: check the highest in `docs/limitations.md` at the lane's tip; F-04 holds FL-144 to FL-148 and FL-156, F-01 FL-149 to FL-155.
- Roles (risk: authority, personal data, safety): qa (Grok) writes the REDs, the coder (Claude, Opus) implements, a fresh Opus reviewer
  reviews; at most two fix rounds.
