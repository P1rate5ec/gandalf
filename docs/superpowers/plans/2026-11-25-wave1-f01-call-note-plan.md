# F-01: the note of a call, and the text of it — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every ended call has a short note made only from committed records, on its page and, when the owner turns it on, as one text to his own number.

**Architecture:** A pure function in `src/domain/call_note/` turns a records object into a title and lines. `src/services/call_note.ts` reads those records and writes nothing. The call page shows it; a new delivery source, `call_note`, sends it through the existing ledger, allow-list and worker; reminders of an emergency to the first person carry it too. Nothing of the note is stored.

**Tech Stack:** TypeScript on Node 26, drizzle-orm 0.45 (PGlite in unit tests, PostgreSQL 15+ in `tests/postgres`), vitest 5. No new package.

**Spec:** `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md`, sections 2, 7, 10 (row F-01) and 12 Q4 (approved, D-103). D4, Q-51, D-100.

Status: plan only. Nothing was built or run. Names were read on `lane/w1-ui02` `3f615e6` (the page) and `lane/w1-f02` `f072a5b` (everything else). The lane starts on both merged with the card lane. If 0019 is taken then, stop and ask.
## Roles
| Step mark | Who | Rule |
|---|---|---|
| **[T]** | Test author (opus) | Writes the red tests of Tasks 1 to 10, one commit per task, before any implementation. Sees them fail for the stated reason |
| **[I]** | A different implementer (opus) | Source only. Changes no test; a test it believes wrong goes back to the test author |
| **[R]** | Independent security reviewer (opus) | Wrote none of it. Task 11 |
## Global Constraints
- "Code builds it on read; nothing new is stored for the page." The reader writes no table and calls no model.
- "Confirmed on this call" comes only from that call's own committed confirmations, by `call_id`: never from the contact's record, so a later call or edit never changes an old note. Caller ID is not identity: "number they called from".
- Words from the model are never shown: task titles and bodies, purposes, details, read-backs, the call summary, `job_type` (except C6). Nor is anything the caller said.
- "Names are stripped of links and control characters and cut at 60." A withdrawn number, or one that may be card digits, is never shown or sent.
- Only an ended call has a note. Seeded and simulated calls are labelled. Words erased by retention: "No longer kept".
- `DELIVERY_CALL_NOTES`: off by default, one per call, 60 s or more after the call ended, to `OWNER_ALERT_TO` only and only if it is on the allow-list, by text message and never WhatsApp, never for a simulated or seeded call, nothing born before `DELIVERY_SINCE`.
- Cap: 50 in a rolling 24 hours, then one "More calls came in. Open the app." Customers' caps do not count it, and it does not count against them.
- The first emergency text and every text to `alert.second` stay byte for byte as they are. The note may never delay or stop an emergency.
- `src/domain` is pure; `src/http/admin` imports services, domain, config, itself and ports; nothing here imports `src/services/owner`. Source files stay under 400 lines (`inspection.ts`, 683 already, gains only Task 5's few).
- Logs, errors and audit rows carry a kind or a code, never the note. `pnpm check` is the gate; `pnpm test:pg` proves Tasks 1, 8 and 10. Heavy runs only when no other is running on this machine.
- Nothing real is sent in this lane. Wave 1 proves it with the fake sender.
## Review Focus
Input classes the spec implies but does not name. Each is pinned in the task given.
1. **A caller names themselves with a link, an override character or digits**, confirms it, and it reaches the owner's lock screen (Tasks 2, 7).
2. **The first half of a card, read back and confirmed as a phone number before the rest was said.** "A confirmed action stands" in `card_withdrawal.ts`, so the digits are still in the row (Tasks 2, 3, 4).
3. **The records cannot be read, or the query breaks, inside the emergency's own transaction.** In PostgreSQL that aborts it (Task 9).
4. **Two workers at the fiftieth note; a retry while the cap is full; a process killed between a block and the "more" line** (Task 8).
5. **An old call that is new to this database** (spool import, clock moved, `DELIVERY_SINCE` moved) (Task 7).
## File structure
| File | Responsibility |
|---|---|
| Create `src/domain/call_note/records.ts` | The records object and the note's type |
| Create `src/domain/call_note/strip.ts` | What may be shown of a name, a catalogue name, a number |
| Create `src/domain/call_note/{details,note}.ts` | Who, and confirmed or not; the lines and the text (pure) |
| Create `src/services/call_note.ts`, `src/services/call_note_records.ts` | Build it; read the rows |
| Create `src/services/delivery/source_call_note.ts` | Which notes wait, and one judged |
| Create `src/db/migrations/0019_call_note_source.sql` + snapshot; modify `meta/_journal.json` | Generated |
| Modify `src/db/schema_carrier.ts`, `src/services/erased_call.ts` | The source word and one check; accept `DbOrTx` |
| Modify `src/services/inspection.ts`, `src/http/admin/view_call_note.ts` | `CallView.note`; the page |
| Modify `src/services/delivery/{settings,worker,source_alert}.ts` | Fifth switch, source, reminder |
| Modify `src/config/carrier_env.ts`, `src/cli/{carrier_settings,deliver}.ts`, `src/services/preflight/checks_carrier.ts` | Fifth switch |
| Modify `docs/runbooks/{carrier,operations}.md`, `docs/limitations.md` | Task 11 |
## Contradictions found, with the ruling this plan builds
| # | The design (or the brief) says | The code says | Ruling |
|---|---|---|---|
| C1 | UI-02: "F-01 replaces this body and nothing else" | `callNote(view: CallView, ...)` gets neither confirmations, appointments, tasks nor configuration | `CallView` gains `note`, filled by `getCallView`. If building it throws, the page opens and says the note could not be built |
| C2 | "The note of a call" | `calls` also holds website forms, web chats and texts (`WEB_FORM_PROVIDERS`, `"text_web_chat"`, `"text_sms"`), all `is_simulated` false | The page labels them ("Website form", "Text conversation") and never says "missed call". The **text** goes only for provider `"twilio"`, a positive list |
| C3 | Simulated calls never send and are labelled | A test-phone call is provider `testphone` with `is_simulated` **false** | C2's list stops the send. The page labels it "Test phone" by provider |
| C4 | Confirmed "by `call_id`", "else not confirmed" | Details saved without a read-back (spool, forms: `saveUnverifiedCallerDetails`) leave no value on the call, only an audit with field names | Fixed words, "Details were given. Not confirmed.", and no value. The contact's value could be a later call's |
| C5 | A withdrawn number is never shown | `card_withdrawal.ts` leaves confirmed actions alone; card lane residues S-1, S-3, S-5, R2-4 | On a call with any card event the note shows only a number confirmed strictly after the last one, or the line's own. Stricter than the design, and on purpose: a true number may be hidden, never a card shown |
| C6 | A service name when the stored job type "equals exactly one" | `config.website.services[].name` is the only list; two entries may share a name | `===`, and exactly one entry. The word shown is the configuration's |
| C7 | "a withheld number" (brief) | `from_e164` null also means erased, aged out, or a bad value | "No number on record", never "withheld" |
| C8 | Text message only, "not WhatsApp (Q4)" | `OWNER_ALERT_CHANNEL` may be `whatsapp`, and the reminder uses it | A note is always `sms`, whatever the alert channel. A WhatsApp reminder stays as today, without the note |
| C9 | Cap 50 "then one line" | Says nothing of the calls over the cap | Each is closed, `blocked` `call_note_cap`, so it does not trickle out a day later. One line in any 24 h |
| C10 | "Each new column has a retention entry" | 0019 adds none | No entry; `PERSONAL_DATA_COLUMNS` stays 88. `carrier_deliveries` holds no words. A test shows it |
| C11 | Booked "Thu 10:00" | A visit can be 14 days out, and a text is read later | Always the date too: "Thu 10 Jan 10:00" |
| C12 | Reminders add the note; the note has its own switch | Two switches | The reminder follows `DELIVERY_OWNER_ALERTS` alone (D-100 is his yes). The first person may get the same facts twice on an urgent call |
| C13 | A source's failure is that source's | `candidates()` awaits every source before the first send; one that throws stops the emergencies | `call_note` is asked last and a failure there is caught, counted in `errors` and logged by kind |
| C14 | Heartbeat `off` "when all four switches are off" | Five now | `stateOf`, `isOn`, `deliveryProblems`, preflight, both runbooks and their tests (Task 6) |

### Task 1: The source word (migration 0019)
**Files:** Modify `src/db/schema_carrier.ts`, `meta/_journal.json` (generated, idx 19). Create `src/db/migrations/0019_call_note_source.sql`, `meta/0019_snapshot.json`. Test: create `tests/integration/db/call_note_source.test.ts`.

**Interfaces — Produces:** `DELIVERY_SOURCES` ends with `"call_note"`; check `carrier_deliveries_call_note_check`: `"source" <> 'call_note' or ("recipient_kind" = 'owner' and "channel" = 'sms')`. The database itself then refuses a note to a customer or by WhatsApp. No column, index, trigger or grant. Generate with `pnpm exec drizzle-kit generate --name call_note_source`; the SQL drops and adds the source check and adds the new one.
- [ ] **Step 1 [T]: red tests** (PGlite, `createTestDeps`; `put(over)` inserts a valid `sent` row through drizzle)
```ts
test.each([
	["owner, sms", { recipientKind: "owner", channel: "sms" }, true],
	["a customer", { recipientKind: "customer", channel: "sms" }, false],
	["whatsapp", { recipientKind: "owner", channel: "whatsapp" }, false],
	["email", { recipientKind: "owner", channel: "email" }, false],
])("a call note to %s", async (_, over, allowed) => {
	const insert = put({ source: "call_note", ...over });
	if (allowed) await expect(insert).resolves.toBeDefined();
	else await expect(insert.catch((e) => { throw new Error(sqlState(e)); })).rejects.toThrow("23514");
});
test("the old sources are as they were, and an unknown one is refused", async () => {
	for (const source of ["outbound_message", "follow_up", "owner_alert", "text_reply"])
		await put({ source, recipientKind: "owner", channel: "whatsapp" });
	await expect(put({ source: "call_notes" })).rejects.toThrow();
});
test("no column was added, so no retention entry is owed", () => {
	expect(Object.keys(getTableColumns(carrierDeliveries))).toHaveLength(18);
});
test("a sent note cannot go back to sending", ...); // update state to 'retry' on a sent call_note row: the 0014 trigger raises
```
- [ ] **Step 2 [T]:** `pnpm exec vitest run tests/integration/db/call_note_source.test.ts`; expected FAIL (source check). Commit `test: the call note's source (red)`.
- [ ] **Step 3 [I]:** Implement; run it with `tests/integration/db/{migrations,constraints,retention_coverage}.test.ts`; PASS. A second `drizzle-kit generate` says no changes. Commit `feat: migration 0019, the call note's source`.

### Task 2: What may be shown (pure)
**Files:** Create `src/domain/call_note/strip.ts`. Test: create `tests/unit/call_note/strip.test.ts`.

**Interfaces — Produces:**
```ts
export const MAX_SHOWN_NAME = 60;
export function shownName(stored: unknown): string | null;        // null: nothing fit to show
export function shownPhone(stored: string): string;               // "+14165550107" -> "416 555 0107"; other countries and "ext N" as stored
export function mayBeCard(stored: string): boolean;               // redactCardNumbers(digits and text).redactions > 0, or cardsWithin(its digits) is not empty (card_brands.ts)
```
Decisions: `shownName` runs `cleanUntrustedText` (`domain/safety/untrusted_text.ts`), then NFKC, then cleans again; drops each space-separated word that holds `://`, `/`, `\`, `@`, `<`, `>` or a letter, dot, two letters; returns null if `maskLongNumbers` would change what is left or it holds a redaction mark; collapses spaces; cuts at 60 without splitting a surrogate pair. Not a string: null. Used for catalogue names too.
- [ ] **Step 1 [T]: red tests**
```ts
test.each([
	["Maria Lopez", "Maria Lopez"],
	["Maria‮ zepoL\u0000", "Maria zepoL"],
	["Ma​ria  \n Lopez", "Maria Lopez"],
	["Maria https://evil.example/x", "Maria"],
	["Maria evil.example", "Maria"],
	["Maria ｅｖｉｌ．ｅｘａｍｐｌｅ", "Maria"],          // full-width, seen only after NFKC
	["a@b.co", null], ["   ", null], ["\u{E0041}\u{E0042}", null],
	["Call four one six five five five oh one oh seven", null],
	[`Maria ${CARD_REDACTION_MARK}`, null],
	[{ toString: () => "x" }, null], [null, null],
	["J. Lee", "J. Lee"], ["Anne-Marie O'Neil", "Anne-Marie O'Neil"],
])("name %j", (given, shown) => expect(shownName(given)).toBe(shown));
test("sixty, and no half of a pair", () => {
	const long = shownName(`${"a".repeat(59)}😀😀`);
	expect(long).toBe("a".repeat(59));
	expect(shownName("b".repeat(90))).toHaveLength(60);
});
test.each([["+14165550107", "416 555 0107"], ["+14165550107 ext 12", "416 555 0107 ext 12"], ["+442071838750", "+442071838750"], ["5550107", "5550107"]])("phone %s", ...toBe);
test("a card in any dress", () => {
	const card = ["4111", "1111", "1111", "1111"];
	for (const joined of [card.join(""), card.join(" "), `+${card.join("")}`, `${card.join("-")} ext 1`]) expect(mayBeCard(joined)).toBe(true);
	expect(mayBeCard("+14165550107")).toBe(false);
});
```
- [ ] **Step 2 [T]:** `pnpm exec vitest run tests/unit/call_note/strip.test.ts`; FAIL (module missing). Commit `test: what a note may show (red)`.
- [ ] **Step 3 [I]:** Implement; PASS. Commit `feat: what a note may show`.

### Task 3: The note, as a pure function over records
**Files:** Create `src/domain/call_note/{records,details,note}.ts`. Test: create `tests/unit/call_note/{details,note,text}.test.ts`, `tests/unit/call_note/records_support.ts`.

**Interfaces — Produces:**
```ts
// records.ts
export type CallSort = "phone" | "test_phone" | "web_form" | "web_chat" | "text";
export interface DetailsAction { readonly status: string; readonly committed: boolean; readonly rejected_by_caller: boolean; readonly phone_withdrawn: boolean;
	readonly created_at: Date; readonly resolved_at: Date | null; readonly name?: string; readonly phone?: string }
export interface VisitStep { readonly kind: "booked" | "moved" | "cancelled" | "change_requested"; readonly appointment_id: string; readonly from_id: string | null; readonly starts_at: Date }
export interface NoteRecords {
	readonly call: { readonly sort: CallSort; readonly ended_at: Date | null; readonly end_reason: string | null; readonly from_e164: string | null; readonly urgent: boolean; readonly simulated: boolean; readonly seeded: boolean };
	readonly erased: boolean; readonly caller_heard: boolean;
	readonly details: readonly DetailsAction[]; readonly unverified_fields: readonly string[];
	readonly card: { readonly any: boolean; readonly undated: boolean; readonly last_at: Date | null };
	readonly lead_kinds: readonly LeadKind[]; readonly job_types: readonly string[]; readonly products: readonly string[]; readonly task_kinds: readonly TaskKind[];
	readonly visits: readonly VisitStep[]; readonly transferred: boolean;
	readonly waiting: { readonly open_tasks: readonly TaskKind[]; readonly alert: boolean; readonly messages: number; readonly product_requests: number };
	readonly services: readonly string[]; readonly timezone: string | null;
}
// details.ts
export interface Who { readonly name: { readonly shown: string; readonly confirmed: boolean } | null; readonly phone: { readonly shown: string; readonly confirmed: boolean } | null; readonly phone_hidden: boolean; readonly line: string | null; readonly unread: boolean }
export function whoOf(records: NoteRecords): Who;
// note.ts
export type CallNote = { readonly state: "not_ended" } | { readonly state: "not_kept" } | { readonly state: "note"; readonly labels: readonly string[]; readonly lines: readonly string[] };
export function callNoteOf(records: NoteRecords): CallNote;
export const MAX_NOTE_TEXT = 480;
export function noteText(note: CallNote): string | null; // null unless state "note"; lines joined with a space; whole lines dropped from the middle, never the first or the last
```
**Rules, in order.** Not ended: `not_ended`. Erased: `not_kept` and not one fact. Lines are shown in the order who, wanted, urgent, outcome, number, waiting:
1. **Who.** Name and phone each from the latest `committed` details action holding it: "(confirmed on this call)". Otherwise the latest one not rejected by the caller and not withdrawn: "(not confirmed)". "Latest" is `resolved_at` for committed, `created_at` otherwise. No value but `unverified_fields` not empty: "Details were given. Not confirmed."
2. **Number.** Hidden (with `phone_hidden`) if `mayBeCard`, or `phone_withdrawn`, or `card.any` and not (committed and `resolved_at` strictly after `last_at` and not `undated`). The line's own number (equal to `from_e164`) is never hidden. Shown: "Call back 416 555 0107 (confirmed on this call)." or "Number given 416 555 0107 (not confirmed)." Hidden: "A number was given and is not shown: card digits were given on this call." Then, if none is confirmed and the line has one: "They called from 416 555 0199 (not proof of who called)." Neither: "No number on record."
3. **Missed** (`phone` or `test_phone`, and no caller speech or keys): the first line is "Missed call from 416 555 0199." or "Missed call. No number on record.", in place of 1, 2 and 4.
4. **What they wanted.** Lead kinds: "Construction inquiry.", "Product inquiry.", "General inquiry."; a service name by C6: "Construction inquiry: Roof repair."; products by `shownName`, at most 3, then "and N more"; else the first of the task kinds in the order urgent, estimate_request, callback, product_inquiry, offer_review, follow_up, in fixed words; else "Left no request."
5. **Urgent.** "Urgent."
6. **Outcome.** "Booked Thu 10 Jan 10:00.", "Moved to ...", "Cancelled the visit of ...", "Asked to change a visit.", "Put through to a person.", `voicemail`: "Went to voicemail.", `limit_reached`, `provider_failure`, `internal_failure`: "The call ended early." A visit booked then moved on this call shows once, with its last time; booked then cancelled says both. No time zone: "Booked a visit (time zone not set)."
7. **Waiting**, always last: "For you: the urgent task, call back, 2 messages to approve, 1 product request, ..." in one fixed order and in fixed words for each `TaskKind`; nothing waiting: "Nothing for you to do." Live on the page, as of sending in the text.
8. **Labels**, beside the lines: "Test call" (simulated), "Example" (seeded), "Test phone", "Website form", "Web chat", "Text conversation".
- [ ] **Step 1 [T]: red tests** (`rec(over)` gives a quiet ended phone call; `saved(over)` a committed action)
```ts
test("the design's example", () => {
	expect(lines(rec({ details: [saved({ name: "Maria Lopez", phone: "+14165550107" })], lead_kinds: ["construction"], visits: [booked(THU_10)], call: { urgent: true } }))).toEqual([
		"Maria Lopez (confirmed on this call).", "Construction inquiry.", "Urgent.", "Booked Thu 10 Jan 10:00.",
		"Call back 416 555 0107 (confirmed on this call).", "Nothing for you to do."]);
});
test("a proposed, expired or failed save is not confirmed; a declined one is not shown", () => {
	for (const status of ["proposed", "expired", "failed", "superseded"]) expect(first({ details: [saved({ status, committed: false, name: "Maria" })] })).toBe("Maria (not confirmed).");
	expect(first({ details: [saved({ status: "declined", committed: false, rejected_by_caller: true, name: "Maria" })] })).not.toContain("Maria");
});
test("a later unconfirmed change does not take the place of a confirmed value", ...); // confirmed "Maria" at 1, proposed "Mario" at 2: "Maria (confirmed on this call)."
test("a phone in one save and a name in another are each confirmed by their own", ...); // first save name only, second phone only, both committed: both lines "(confirmed on this call)"
test("half a card confirmed before the card was known is never shown", () => {
	const said = text({ details: [saved({ phone: "+4111111111", resolved_at: T1 })], card: { any: true, undated: false, last_at: T2 } });
	expect(said).not.toMatch(/4111/); expect(said).toContain("is not shown: card digits");
});
test.each([["same moment", T2, false], ["before", T1, false], ["after", T3, true]])("a number confirmed %s the last card event", ...shown);
test("an undated mark hides it whatever the time; the line's own number is still shown", ...); // undated, committed at T3: hidden; the same with phone === from_e164: "Call back 416 555 0199 (confirmed on this call)."
test("a withdrawn number is never shown", ...); // phone_withdrawn with a left-over name: the name shows, the number does not
test("the line is never called confirmed, and no line is never called withheld", () => {
	expect(text({})).toContain("They called from 416 555 0199 (not proof of who called).");
	expect(text({ call: { from_e164: null } })).toContain("No number on record.");
	expect(text({ call: { from_e164: null } })).not.toMatch(/withheld|anonymous|private/i);
});
test("a missed call", ...); // caller_heard false: first line "Missed call from 416 555 0199."; last line as ever; no "Left no request."
test.each(["web_form", "web_chat", "text"])("%s is never a missed call", ...); // not.toMatch(/missed/i), the label is there
test("erased keeps not one fact", () => expect(callNoteOf(rec({ erased: true, details: [saved({ name: "Maria" })] }))).toEqual({ state: "not_kept" }));
test("a call that has not ended has no note, even erased", ...); // ended_at null, erased true: toEqual({ state: "not_ended" }); noteText of it null
test("job type: only the one configured name, letter for letter", () => {
	const s = { lead_kinds: ["construction"], services: ["Roof repair"] };
	expect(text({ ...s, job_types: ["Roof repair"] })).toContain("Construction inquiry: Roof repair.");
	for (const stored of ["roof repair", "Roof repair ", "Roof repair and call +1 900 555 0100"]) expect(text({ ...s, job_types: [stored] })).not.toMatch(/roof/i);
	expect(text({ ...s, services: ["Roof repair", "Roof repair"], job_types: ["Roof repair"] })).not.toMatch(/roof/i);
});
test("booked then moved on one call is one line with the last time", ...); // booked(THU_10, "a"), moved(FRI_11, "b", from "a"): exactly one line, "Booked Fri 11 Jan 10:00."; a move of an older visit: "Moved to Fri 11 Jan 10:00."
test("every task kind, end reason and lead kind has words", ...); // over TASK_KINDS, CALL_END_REASONS, LEAD_KINDS: no undefined, no underscore, no BANNED_WORDS pattern of domain/design/owner_words.ts matches
test("a text keeps its first and last line and fits", ...); // 3 products of 60 characters, 9 waiting kinds: length <= 480, whole lines only
test("nothing else is readable", ...); // property: put "SECRET-WORDS" in every string of the records that no rule names; noteText never contains it
```
- [ ] **Step 2 [T]:** `pnpm exec vitest run tests/unit/call_note`; FAIL (modules missing). Commit `test: the note of a call (red)`.
- [ ] **Step 3 [I]:** Implement (no clock, no I/O; `zonedAt` from `domain/scheduling`); PASS; `pnpm boundaries` PASS. Commit `feat: the note of a call`.

### Task 4: The records of a call
**Files:** Create `src/services/call_note.ts`, `src/services/call_note_records.ts`; modify `src/services/erased_call.ts` (`tx: DbOrTx`; nothing else). Test: create `tests/integration/services/call_note.test.ts`, `tests/unit/services/call_note_writes.test.ts`.

**Interfaces — Consumes:** Task 3. **Produces:** `readNoteRecords(deps: ServiceDeps, call_id: string): Promise<NoteRecords | undefined>`; `buildCallNote(deps: ServiceDeps, call_id: string): Promise<CallNote | undefined>` (undefined: no such call).

Where each comes from, every read by `call_id`:
- Details: `pending_actions` with `tool_name = "save_caller_details"`. `committed` = status `confirmed` **and** `result.status === "ok"`. `rejectedByCaller(row)` and `PHONE_NOT_KEPT` are reused; `phone` is `phone_e164`, else `phone_raw`. A payload that is not an object, or a field not a string, gives nothing.
- `unverified_fields`: `data.fields` of the call's `contact_details_saved_unverified` audits; names only.
- Card: audits `card_redacted`, `action_card_withdrawn`, `contact_phone_withdrawn` (dated); a caller turn holding either redaction mark with no such audit, or `PHONE_NOT_KEPT` with none (undated).
- `caller_heard`: a `call_turns` row, role caller, kind speech or dtmf. `erased`: `isErasedCall`.
- Visits: `appointment_booked`, `appointment_rescheduled`, `appointment_cancelled`, `appointment_change_requested` audits of the call, time from `appointments`. A row whose appointment is gone is left out.
- Waiting: `tasks` open or in_progress by `call_id`; `owner_alerts` not acknowledged; `outbound_messages` `pending_approval`; `product_requests` `pending_owner_approval`.
- Sort: `WEB_FORM_PROVIDERS`, `WEB_CHAT_PROVIDER`, `"text_sms"`, `"testphone"`; everything else phone.
- Not read at all: `contacts` values, `call_turns.text` beyond the marks and erasure words, `calls.summary`, task titles and bodies.
- [ ] **Step 1 [T]: red tests** (real tools through `CallHarness` where a confirmation is needed, so the rows are the receptionist's own)
```ts
test("confirmed on this call, through the real save and yes", ...);          // "Maria Lopez (confirmed on this call)."
test("a later call that changes the contact changes nothing here", async () => {
	const before = await buildCallNote(h.deps, first);
	await saveAndConfirm(second, { full_name: "Other Name", phone: "+14165550188" });
	await h.deps.db.update(contacts).set({ fullName: "Edited By Hand", phoneE164: "+14165550177" });
	expect(await buildCallNote(h.deps, first)).toEqual(before);
});
test("another call's confirmation is never this call's", ...);               // same contact, second call saved nothing: no name, the line only
test("confirmed whose commit failed is not confirmed", ...);                 // status confirmed, result {status:"error"}: "(not confirmed)"
test("saved without a read-back: fixed words and no value", ...);            // saveUnverifiedCallerDetails: "Details were given. Not confirmed."; not.toContain the name or number
test("a card typed in parts, the first part confirmed as the phone", ...);   // through appendTurn and the real withdrawal: no run of 4 of the card's digits in JSON.stringify(note)
test("a withdrawn phone", ...);                                               // PHONE_NOT_KEPT row: the hidden words, and "For you:" names the follow-up
test("model text never shows", ...);                                          // MODEL = "zebra-quartz" in task title, body, lead job type, location, summary, read-back, purpose, cancel reason
test("a contact erased, and a transcript aged out, are No longer kept", ...); // deleteContactData; the age purge
test("missed, erased line", ...);                                             // no turns, from_e164 null: "Missed call. No number on record."
test("a malformed payload, an odd end and a deleted product do not throw", ...); // payload [] and full_name 7, end_reason null: state "note", "No number on record." or the line, last line present
test("two reads are the same and write nothing", ...);                        // every table's count before and after
```
`call_note_writes.test.ts`: `writersOf("src/services/call_note.ts")` is empty; its import closure holds nothing under `src/services/owner`, `src/adapters` or a model port.
- [ ] **Step 2 [T]:** Run both; FAIL (module missing). Commit `test: the records of a note (red)`.
- [ ] **Step 3 [I]:** Implement; run both with `tests/integration/services` for spool and erasure; PASS. Commit `feat: the records of a note`.

### Task 5: The call page
**Files:** Modify `src/services/inspection.ts` (`CallView`: `note: CallNote | null`, null when building threw), `src/http/admin/view_call_note.ts`. Test: modify `tests/integration/http/admin_views.test.ts` (three tests named in C1's place: "until F-01 the note says there is none...", "a call that has not ended says so...", "an ended call with no words on record..."), `tests/integration/cli/preview_layout_checks.ts` (its cast `CallView` gains a `note` of long and hostile lines); create `tests/integration/http/call_note_page.test.ts`.

**Interfaces — Produces:** `callNote(view: CallView, fmt: Formatter): SafeHtml`, same section (`id="note"`, `aria-label="Note"`, class `call-note`), labels with the existing pill component, lines as `<p>`. `renderCalls` (the list) does not build notes.
- [ ] **Step 1 [T]: red tests**
```ts
test("the note is on the page, in place of the old words", ...);   // note section contains "Left no request." and not "There is no note for this call yet."
test("not ended", ...);                                              // "This call has not ended." and no other <p> in the section
test("no longer kept", ...);                                         // after deleteContactData: "No longer kept"; no name, no digits in the section
test("the labels", ...);                                             // simulated: "Test call"; seeded: "Example"; testphone: "Test phone"
test("a hostile name is text, not markup or a link", ...);          // XSS_SCRIPT and XSS_IMG confirmed as names: section has no <script, no <img, no "http"
test("a note that cannot be built leaves the page", async () => {
	await fx.deps.db.execute(sql.raw("alter table appointments rename to appointments_gone"));
	const page = await get(`/calls/${fx.callId}`);
	expect(page.statusCode).toBe(200);
	expect(page.body).toContain("This note could not be built.");
	expect(page.body).not.toContain("Nothing for you to do");
});
test("the page claims nothing about sending", ...);                  // claimsAboutSending(section) is []
```
The design's and the words checks (`BANNED_WORDS`, `SNAKE_CASE`, 320 px) run over it through the existing watchers.
- [ ] **Step 2 [T]:** Run the three files; FAIL. Commit `test: the note on the call page (red)`.
- [ ] **Step 3 [I]:** Implement; run with `tests/integration/http` and `tests/integration/cli/ui_preview.test.ts`; PASS. Commit `feat: the note on the call page`.

### Task 6: The fifth switch
**Files:** Modify `src/config/carrier_env.ts`, `src/cli/carrier_settings.ts`, `src/services/delivery/settings.ts`, `src/services/delivery/worker.ts` (`isOn`), `src/cli/deliver.ts` (`stateOf` and its comment), `src/services/preflight/checks_carrier.ts`. Test: modify `tests/unit/config/carrier_env.test.ts`, `tests/unit/services/preflight/checks_carrier.test.ts`, `tests/unit/cli/testdrive_plan.test.ts` (add `"DELIVERY_CALL_NOTES"` to the sending names), `tests/integration/delivery/cli.test.ts`, `tests/integration/delivery/support.ts` (`ON`: `call_notes: false`, so no existing test changes; `OFF`: false), `fictional_consent.test.ts` if it lists fields.

**Interfaces — Produces:** env `DELIVERY_CALL_NOTES` (onOff, default false); `DeliverySettings.call_notes: boolean`. `deliveryProblems` with it on asks for `DELIVERY_SINCE`, the three Twilio names, `OWNER_ALERT_TO`, and `OWNER_ALERT_TO` different from `TWILIO_PHONE_NUMBER`; it does not ask for the second person or for WhatsApp.
- [ ] **Step 1 [T]: red tests**
```ts
// cli.test.ts, the existing table in "the delivery worker's state word"
["DELIVERY_CALL_NOTES", { OWNER_ALERT_TO: OWNER }],
// carrier_env.test.ts
expect(loadEnv({})).toMatchObject({ DELIVERY_CALL_NOTES: false });
expect(deliveryProblems(loadEnv({ DELIVERY_CALL_NOTES: "on" })).join(" ")).toMatch(/DELIVERY_SINCE.*TWILIO_ACCOUNT_SID.*OWNER_ALERT_TO/s);
expect(deliveryProblems(loadEnv({ ...FULL, DELIVERY_CALL_NOTES: "on", DELIVERY_SINCE: "2030-01-01T00:00:00Z", OWNER_ALERT_TO: FULL.TWILIO_PHONE_NUMBER }))).toHaveLength(1);
// preflight: alone and complete it is judged like the others
expect(codes({ ...VALUES, CARRIER_VOICE: "on", DELIVERY_CALL_NOTES: "on" })).toEqual(["pass carrier_settings_complete", "warn delivery_nobody_allowed"]);
```
And: with only `DELIVERY_CALL_NOTES=on` the worker records `on` **before** the first candidate is read (the fake's `before` reads the beat), and the page's `sendingOf` is not "Test mode: nothing is sent".
- [ ] **Step 2 [T]:** Run the four files; FAIL. Commit `test: the fifth switch (red)`.
- [ ] **Step 3 [I]:** Implement; PASS; `grep -rn "DELIVERY_FOLLOW_UPS" src` shows no list without the new name. Commit `feat: the fifth switch, off by default`.

### Task 7: The source `call_note`
**Files:** Create `src/services/delivery/source_call_note.ts`; modify `src/services/delivery/worker.ts` (`candidates`, `loader`). Test: create `tests/integration/delivery/call_notes.test.ts`.

**Interfaces — Produces:**
```ts
export const CALL_NOTE_PROVIDERS = ["twilio"] as const;
export const CALL_NOTE_WAIT_MS = 60_000;
export const callNoteKey = (call_id: string) => `call_note:${call_id}`;
export function callNoteCandidates(deps: ServiceDeps, settings: DeliverySettings, now: Date): Promise<Candidate[]>; // [] when off, no alert.first or no floor
export function loadCallNote(ctx: FollowUpContext, settings: DeliverySettings, candidate: Candidate): Promise<Loaded | undefined>;
// worker.ts: candidates(deps, settings, onSourceError?: (source: DeliverySource) => void) — C13
```
Decisions: waiting = provider in the list, not simulated, not seeded, `ended_at` ≤ now − 60 s and ≥ `floorOf`, **`started_at` ≥ `settings.since`** (its birth, FL-105), `started_at` ≥ floor − 24 h (so `calls_started_at_idx` serves), and no ledger row for its key, or one in `retry` that is due; oldest first, `MAX_CANDIDATES`. Last of all sources. `recipient_kind` owner, `channel` `"sms"`, `address` `settings.alert.first`, `contact_id` the call's contact (so an erasure closes a waiting retry). Facts: `switch_on: settings.call_notes`, `channel_configured: settings.channels.has("sms")`, `simulated` read again and true for any provider off the list, all four exempt; `wanted` is in order `{hold:"too_soon"}`, `{block:"erased"}`, the cap (Task 8), `true`. The body is built only when the rest would send; a build that throws writes no row and is tried next pass. A retry sends the note as it is then, to `alert.first` as it is then.
- [ ] **Step 1 [T]: red tests** (`createDelivery({ call_notes: true, owner_alerts: false, ... })`; `ended(over)` is a twilio call that ended 61 s ago with a confirmed name)
```ts
test("one ended call, one text, to the first person", async () => {
	const id = await ended();
	await d.pass(); await d.pass();
	expect(d.sender.sent).toHaveLength(1);
	expect(d.sender.sent[0]).toMatchObject({ channel: "sms", to: OWNER });
	expect(d.sender.sent[0]?.body).toContain("Maria Lopez (confirmed on this call).");
	expect(await rows(d.w)).toMatchObject([{ source: "call_note", sourceId: id, idempotencyKey: `call_note:${id}`, recipientKind: "owner", channel: "sms", state: "sent" }]);
});
test.each([[59_999, 0], [60_000, 1]])("%i ms after the end: %i", ...); // sender.sent has that length
test.each([["off", { call_notes: false }], ["nobody listed", { allow_list: { kind: "nobody" } }], ["only the second listed", { allow_list: { kind: "list", addresses: [SECOND] } }], ["no since", { since: undefined }], ["no first", { alert: { ...ON.alert, first: undefined } }]])("%s: nothing is sent", ...sent 0);
test.each(["sim", "chat", "testphone", "web_form", "web_booking", "web_visit", "text_web_chat", "text_sms", "something_new"])("provider %s never texts", ...sent 0, rows []);
test.each([{ isSimulated: true }, { isSeeded: true }, { endedAt: null }])("%j never texts", ...); // sent 0 and rows []
test("whatsapp alerts: the note is still a text message", ...);                // alert.channel whatsapp: sent[0].channel "sms"; with channels without sms: 0 sent
test("born before DELIVERY_SINCE, ended after it: never", ...);                // FL-105's shape
test("an import of an old call: older than max_age_ms: never", ...); // ended 24 h and 1 ms ago, since far earlier: sent 0
test("a switch turned on later does not send yesterday's", ...);               // since is now: 0
test("a retry keeps its key and is judged again", ...);                        // answers ["unavailable"], then 60 s: attempts 2, sender called twice, one row
test("a killed send is never sent again", ...);                                 // answers ["throw"], lease runs out: unknown, sent length stays 1
test("the name's link never reaches the phone", ...);                           // sent[0].body not.toMatch(/https?:|\.example|‮/)
test("the customers' caps neither stop it nor see it", ...);                    // daily_cap 0: sent 1; then an outbound message with daily_cap 1 still goes
test("a broken source never stops an emergency", async () => {
	await alert(d.w);
	await d.deps.db.execute(sql.raw("alter table calls rename column provider to provider_gone"));
	const report = await d.pass({ owner_alerts: true });
	expect(d.sender.sent).toHaveLength(1);
	expect(report.errors).toBe(1);
});
test("the dry run says would send and writes nothing", ...); // dryRun: [{ source: "call_note", would: "send", reason: null }]; rows []; sent 0
test("no log line and no audit row holds the note", ...); // JSON of audit_events and of every log call: not.toMatch(/Maria|5550107|555 0107/)
```
- [ ] **Step 2 [T]:** Run it; FAIL (module missing). Commit `test: the call note's text (red)`.
- [ ] **Step 3 [I]:** Implement; run `tests/integration/delivery`; PASS. Commit `feat: the call note's text, off`.

### Task 8: The cap and the one line
**Files:** Modify `src/services/delivery/source_call_note.ts`. Test: create `tests/integration/delivery/call_note_cap.test.ts`, `tests/postgres/call_note_cap.pgtest.ts`.

**Interfaces — Produces:** `CALL_NOTE_DAILY_CAP = 50`; `MORE_CALLS = "More calls came in. Open the app."`; `moreKey = (call_id) => \`call_note_more:${call_id}\``.

Decisions: under the ledger's lock, count rows with `source = 'call_note'`, key like `call_note:%`, state in `people.ts`'s counted states (exported, not copied), `updated_at` > now − 24 h, this key left out. At 50 or more: `{block:"call_note_cap"}`, final. The line is offered from the ledger, not from memory: if a `call_note` row was blocked with `call_note_cap` in the last 24 h and no `call_note_more:` row was created in them, the candidate is the earliest such call's `moreKey`; a due retry of one is offered again. Checked again under the lock: another one there is `{hold:"already_said"}`. It is not counted in the 50, and the switch, the allow-list and the simulated rule are judged as for a note. A `failed` or `unknown` line is not repeated that day.
- [ ] **Step 1 [T]: red tests** (`seedSent(n, at)` inserts sent `call_note` rows)
```ts
test.each([[49, 1, 0], [50, 0, 1], [51, 0, 1]])("with %i sent: %i note, %i line", async (n, notes, more) => {
	await seedSent(n, d.w.now()); await ended();
	await d.pass(); await d.pass(); await d.pass();
	expect(d.sender.sent.filter((m) => m.body !== MORE_CALLS)).toHaveLength(notes);
	expect(d.sender.sent.filter((m) => m.body === MORE_CALLS)).toHaveLength(more);
});
test("one line for many calls, and the blocked ones never trickle out", ...); // 50 sent, 5 calls, a pass each 5 min for 25 h: lines 1, notes 0, five rows blocked call_note_cap
test("the window rolls", ...);                                                  // 50 sent 24 h and 1 ms ago: the note goes
test("failed and blocked rows do not count; sending, retry, unknown and undelivered do", ...); // 50 of each state in turn, one call: notes 1, 1, then 0, 0, 0, 0
test("a retry does not count itself", ...);                                     // 49 sent and one retry: the retry goes
test("a process killed after the block still says the line next time", ...);    // block, new createDelivery on the same world, pass: 1 line
test("switch off after the block: no line", ...); // pass at the cap, then pass({ call_notes: false }) twice: 0 lines
test("customers' rows never count", ...); // 60 sent outbound_message rows: the note goes
```
`call_note_cap.pgtest.ts`: 49 sent, two calls, two `runPass` at once on two connections: exactly one note and, after another pass each, one line.
- [ ] **Step 2 [T]:** Run the first; FAIL. Commit `test: the call note's cap (red)`.
- [ ] **Step 3 [I]:** Implement; PASS; `pnpm test:pg` when the machine is free. Commit `feat: the call note's cap`.

### Task 9: The emergency's reminders
**Files:** Modify `src/services/delivery/source_alert.ts`. Test: create `tests/integration/delivery/alert_note.test.ts`. `alerts.test.ts` is **not** changed.

**Interfaces — Consumes:** `buildCallNote`, `noteText`, `inTransaction` (a savepoint when nested). **Produces:** no new export.

Decisions: only for person 1, time 2 or more, channel `sms`, an alert not acknowledged, a call not simulated or seeded, ended, note in state `note`. Body: today's words, a space, the note's text. The note is read inside `inTransaction(deps, ...)` in a try; any failure, or no note, gives today's body in the same pass. Judge facts, keys and timing are untouched. Needs `DELIVERY_OWNER_ALERTS` only (C12).
- [ ] **Step 1 [T]: red tests**
```ts
const TODAY = (id: string, n?: number) => `Emergency call${n ? ` (reminder ${n})` : ""}: a caller reported something urgent and nobody has acknowledged it yet. Open the urgent task now. Alert ${id.slice(0, 8)}.`;
test("first as today, second with the note, the second person as today", async () => {
	const id = await endedAlert();                       // call ended, name confirmed on it
	await d.pass(); d.w.advance(CHASE); await d.pass(); d.w.advance(CHASE); await d.pass();
	const bodies = (to: string) => d.sender.sent.filter((m) => m.to === to).map((m) => m.body);
	expect(bodies(OWNER)[0]).toBe(TODAY(id));
	expect(bodies(OWNER)[1]).toBe(`${TODAY(id, 2)} ${await textOf(id)}`);
	expect(bodies(SECOND)[0]).toBe(TODAY(id));
});
test("a call still going on: the reminder is today's", ...); // endedAt null: OWNER bodies [TODAY(id), TODAY(id, 2)]
test("whatsapp: every reminder is today's", ...); // alert.channel "whatsapp": the same two bodies, channel "whatsapp"
test("an erased call: today's, with not one fact", ...); // deleteContactData between the two passes: second body TODAY(id, 2)
test("a note that cannot be built neither stops nor delays it, and its row is written", async () => {
	const id = await endedAlert();
	await d.pass(); d.w.advance(CHASE);
	await d.deps.db.execute(sql.raw("alter table appointments rename to appointments_gone"));
	const report = await d.pass();
	expect(d.sender.sent.at(-1)?.body).toBe(TODAY(id, 2));
	expect(report).toMatchObject({ sent: 1, errors: 0 });
	expect((await rows(d.w)).at(-1)).toMatchObject({ source: "owner_alert", state: "sent" });
});
test("card digits on the call are in no reminder", ...); // Task 4's two-part card call: no four digits of the card in row in any body
test("the fifth switch off changes nothing here; on, the call's own note comes too, once", ...); // off: 2 texts to OWNER after a chase; on: 3, one of them key call_note:<call id>
```
- [ ] **Step 2 [T]:** Run it; FAIL (reminder has no note). Commit `test: the reminder carries the note (red)`.
- [ ] **Step 3 [I]:** Implement; run with `alerts.test.ts` unchanged; PASS. Commit `feat: the reminder carries the note`.

### Task 10: Erasure, retention and the roles
**Files:** No source change is expected; a red test here goes back to its task. Test: create `tests/integration/delivery/call_note_retention.test.ts`, `tests/postgres/call_note_roles.pgtest.ts`; modify `tests/unit/db/runtime_role.test.ts` only if its closure list names files.
- [ ] **Step 1 [T]: tests** (they pin the joins; write them before Tasks 7 to 9 are implemented, so they are red with them)
```ts
test("erasing a person closes a note waiting to be tried again", async () => {
	d.sender.answers.push("unavailable"); const { contact } = await endedWithContact();
	await d.pass(); await must(deleteContactData(d.deps, contact.id, "owner"));
	d.w.advance(60 * MINUTE); await d.pass();
	expect(d.sender.sent).toHaveLength(1);
	expect(await rows(d.w)).toMatchObject([{ state: "blocked", errorCode: "contact_erased", toAddress: DELETED }]);
});
test("erased before its text: nothing goes", ...);              // blocked "erased", sent 0
test("an erased call's reminder and page", ...);               // today's words; "No longer kept"
test("by age: the address goes and the note of the call is No longer kept", ...); // the age purge past its cutoff: toAddress EXPIRED; buildCallNote { state: "not_kept" }
test("the ledger, the audit and the logs hold no word of any note", ...); // JSON of carrier_deliveries, audit_events and the log ports: no "Maria", no "5550107"
test("nothing to classify", () => expect(PERSONAL_DATA_COLUMNS).toHaveLength(88));
```
`call_note_roles.pgtest.ts`, on `createScratchPg` with `applyRuntimeGrants`: as **public**, a whole pass with the fifth switch on sends one note with `statements: 8` unchanged, and an emergency reminder carries one; as **office**, `getCallView` gives a note; as public, inserting a `call_note` row to a customer is `23514`. Neither role gains a privilege: `PUBLIC_WRITE_TABLES` and `WORKER_WRITE_TABLES` equal their base-commit lists.
- [ ] **Step 2 [T]:** Commit `test: erasing, age and roles for the note (red)`. **Step 3 [I]:** green with Tasks 7 to 9; `pnpm test:pg` or `BLOCKED` recorded as not proved.

### Task 11: Words, gate, review
**Files:** Modify `docs/runbooks/carrier.md` (section C: "A text to you after each call": `DELIVERY_CALL_NOTES`, `OWNER_ALERT_TO`, its own number on the allow-list, `pnpm deliver --loop`), `docs/runbooks/operations.md` ("all five of its switches"), `docs/limitations.md`, the session log, `docs/decisions/open_questions.md` (the questions below).
- [ ] **Step 1 [I]: limits, dated, each with its proving command or "not proved".** (a) A text already sent stays on the phone and with the phone company after an erasure. (b) Emails and WhatsApp carry no note. (c) `pnpm carrier` and `pnpm deliver` need the same settings (FL-104). (d) A note over the cap is never sent. (e) A call imported after its text was sent, or a task done after it, changes the page and not the text. (f) A name on a lock screen is personal data in sight of whoever holds the phone. (g) A true number may be hidden on a call with card digits; a run of digits no card rule knows (S-3) that was confirmed may be shown. (h) Everything is proved with a fake sender; nothing on a real phone. FL-19 is closed only for the note.
- [ ] **Step 2 [I]:** `pnpm check`; `pnpm test:pg`; `pnpm secrets`; `pnpm ui:preview` and look at a call page. Exact results in the session log. Commit `docs: the note of a call`.
- [ ] **Step 3 [R]: independent security review**, written to `stages/07_review/output/2026-11-25-w1-f01-security-review.md`. Must attack: a number shown that no committed row of this call holds; card digits in any of page, text, reminder (S-1, S-3, S-5, R2-4, parts over several turns, dtmf); model text by any route; look-alike and mixed-script links in a name and a catalogue name; a customer, a second person or WhatsApp getting a note; double send under two workers, a kill and a clock set back; the cap from both sides; `off` recorded while the fifth switch is on; the emergency delayed by a slow or locked read; an erasure racing a send.
- [ ] **Step 4:** Findings go [T] then [I], then [R] again. No push, no merge and no switch turned on by this lane.
## For Bobby (the plan assumes the cautious answer to each)
1. The messaging account, the first real send, turning `DELIVERY_CALL_NOTES` on, and his number on the allow-list.
2. Whether a website form, a web chat or a text conversation should also text him (C2: no).
3. Names and numbers in a text stay on his phone and with the phone company after a person is erased: accept, or send the note without name and number. For counsel too.
4. WhatsApp reminders without the note (C8), and the same facts twice on an urgent call (C12).
5. The signed-in walk of a call page (only he signs in).
## Self-review
- **Coverage.** Section 7: example, confirmed by `call_id`, not confirmed, line (3, 4); withheld, missed, erased, seeded, simulated (3, 4, 5); wanted, outcome, withdrawn (3, 4); stripping (2); what waits (3, 4); the text and every limit on it (6, 7, 8); D4 reminders (9); migration 0019 (1). Section 2: five switches (6). Section 10: fake sender only; retention (1, 10); grants (10). Q4: by the database itself (1) and the source (7).
- **Names.** Every existing name was read at the commits above. Where a test breaks a table to prove a fallback (Tasks 5, 7, 9), [T] checks that only the part under test reads it, and puts it back. New names are used with one spelling: `callNoteOf`, `noteText`, `buildCallNote`, `callNoteKey`, `moreKey`, `call_notes`, `DELIVERY_CALL_NOTES`.
- **Order.** 1 to 5 stand alone and can ship without the text. 6 before 7; 7 before 8; 9 needs 4 only; 10 last.
- **Gaps left on purpose.** Home's and the list's use of the note (UI-03); editing a note; a stored copy; any language but English.

## Coordinator's rulings (2026-11-25; these govern)

- C1 to C14 stand as recommended. C5's stricter rule (after a card event only a number confirmed later, or the line's own) fails towards "not shown": kept.
- Website forms, web chats and texts do not text the owner. Each is Bobby's to change (Q-64, with the two below).
