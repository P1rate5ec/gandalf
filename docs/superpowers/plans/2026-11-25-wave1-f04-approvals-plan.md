# F-04: one approvals queue, and a matching Origin on every page write — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything that waits for the owner's yes is on one page, `/approvals`, where a yes covers exactly what was shown, and no page of the inspection server can be made to write by another site.

**Architecture:** First one central hook in `src/http/admin/app.ts` refuses every write whose `Origin` is not this server's own (closes FL-74). Then a list service in `src/services/office/approvals.ts` reads six sources, each in its own try, and the page answers through existing service functions, each made to compare a hash of what was shown inside its own transaction. Owner services reach the page by injection from `src/cli/admin_server.ts`.

**Tech Stack:** TypeScript on Node 26, Fastify, zod, drizzle-orm 0.45 (PGlite in tests, PostgreSQL in `tests/postgres`), vitest 5. No new package. No script on any page. **No migration.**

**Spec:** `docs/superpowers/specs/2026-11-25-wave1-owner-workplace-design.md`, sections 2, 5 (what Home will call), 6, 10, 12 (Q2). Findings closed or used: FL-74, FL-119.

Status: plan only. Nothing here was built or run. Names were read on `lane/w1-ui02` at `3f615e6` and `lane/w1-f02` at `f072a5b`. The lane starts from **both merged**; a trial merge conflicts in `docs/limitations.md`, `src/http/admin/view_follow_ups.ts`, `src/http/admin/view_functions.ts` and `tests/integration/http/admin_follow_ups.test.ts`, so in those four files use the names as merged.

## Roles

| Step mark | Who | Rule |
|---|---|---|
| **[T]** | Test author (opus) | Writes the red tests of Tasks 1 to 8, one commit per task, before that task's code. Sees them fail for the stated reason |
| **[I]** | A different implementer (opus) | Source only. Changes no test; a test it believes wrong goes back to the test author |
| **[R]** | Independent security reviewer (opus) | Wrote none of it. Task 9 |

## Global Constraints

- Every write: same-origin POST, strict schema, service function, audit row, redirect (303). A refusal writes nothing.
- "Hashes are required in the new forms, and a message that carries a document binds the document's id and version too."
- "Two clicks give one approval; a second says 'Already answered'." "Nothing is approved in bulk."
- "`[Change]` appears only for a message without a document: it edits the words while pending and shows the item again; the old approve form is then refused as changed."
- Order: "carries money first, then messages, then the Assistant; oldest first". Each item says what happens if you do nothing, and its expiry where it has one.
- The button reads "Approve" in test mode and "Approve and send" when delivery is on; while the state is not known it reads "Approve" with "Sending: not known, so it may go out." beside it. A page claims only what was observed: `tests/integration/http/page_claims.ts` holds, so no new text may say "not sent".
- A source that fails shows "Could not load <it>"; it never reads as empty.
- The office database role never writes `owner_agent_*`. `src/http/admin` imports only services, domain, config, itself and ports; `src/services/office` and `src/http/admin` never import `src/services/owner`. `pnpm boundaries` passes with no rule changed.
- No secret is created, derived or stored. No password is read, typed or chosen by an agent. Simulation only.
- Words on pages pass `BANNED_WORDS` (`src/domain/design/owner_words.ts`); names, addresses and bodies go through `html` and are escaped.
- No change to existing callers of the services (assistant tools, `pnpm deliver --approve`, scenarios): every new parameter of an existing service is optional there and **required in the page's schema**.
- `pnpm check` is the gate; `pnpm test:pg` proves the races. Heavy runs only when no other full run is in progress on this machine.

## The ruling on FL-74: matching Origin, not a form token

A matching `Origin`. Why: (1) three servers here already do it (`src/owner/http/app.ts`, `src/http/phone/door.ts`, `src/http/site/security.ts`); (2) a token needs a secret or per-process state, a hidden field in every form now and later, and goes stale at each restart; (3) the attack is another site's page making the browser post with the Basic login it sends by itself; that browser always names the other site in `Origin`, and the page cannot change it; (4) a token would prove nothing more, since a page that could read the token could already read everything. Cost: a tool that posts without `Origin` (curl, a test) must now send one. That is the point: "a missing header refuses".

The rule, word for word. For every method other than GET and HEAD (so a route added later cannot forget it), after the login check: exactly one `Origin` header; it parses as an `http:` or `https:` URL and equals `new URL(origin).origin`; its `host` equals the host of `new URL(<the origin's scheme> + "//" + Host)`, so a default port matches; `Sec-Fetch-Site`, when present, is exactly `same-origin`. `null`, absent, repeated, unreadable: 403 with a plain page, no body parsed, nothing written. Login first (401 before 403), as the existing test expects.

## Review Focus

1. **A write that never reaches a handler's own check:** multipart uploads, an unknown path, a method nobody registered, an `Origin` of `null`, `http://host.evil`, `http://user@host`, a different port, upper case (Task 1).
2. **The page says one thing and the database another between two reads:** a document re-versioned, an audience member erased, a template retired, a visit moved, each between showing and answering (Tasks 2 to 4).
3. **One thing answered in two places at once** (the page, the Assistant, `pnpm deliver --approve`): one answer stands, the other says so, and no audit row says both (Tasks 2, 7, 8).
4. **Words that lie about delivery:** a row sent yesterday while today's state is "test mode"; a yes given in test mode that goes out when sending is turned on (Tasks 5, 7).
5. **A hostile or odd record stops the list:** a 4,000 character body with markup, an Assistant payload that is not JSON, a message whose contact was erased, 201 waiting messages (Task 6).

## File structure

| File | Responsibility |
|---|---|
| Create `src/http/admin/own_origin.ts` | The one Origin rule (pure) |
| Create `src/services/follow_ups/waiting.ts` | Automatic messages waiting: full address, words, hash worked out again |
| Create `src/services/follow_ups/campaign_shown.ts` | What a prepared run would send, and its hash |
| Create `src/services/delivery/shown.ts`, `src/domain/delivery/shown_words.ts` | One row's own delivery record, and its words |
| Create `src/services/office/approvals.ts`, `approvals_types.ts` | The list: kinds, order, duplicates, what happens if you do nothing |
| Create `src/http/admin/routes_approvals.ts`, `approval_actions.ts`, `view_approvals.ts` | `/approvals`, its answers, its page |
| Modify `src/http/admin/app.ts` and all `routes_*.ts` | The hook; `sameOriginWrite` and its parameters go |
| Modify `src/services/office/release.ts`, `src/services/owner/outbound_approval.ts` | Document binding; Change |
| Modify `src/services/follow_ups/assemble.ts`, `owner_campaigns.ts` | Hash now; optional hash on approve and cancel |
| Modify `src/cli/admin_server.ts`, `src/cli/ui_preview.ts`, `src/http/admin/places.ts`, `pages.ts`, `follow_up_actions.ts`, `view_follow_ups.ts`, `view_functions.ts` | Injection, preview file, tab, one queue only, delivery words |

## Contradictions found, with the ruling this plan builds

| # | The design or a finding says | The code says | Ruling |
|---|---|---|---|
| C1 | A matching Origin closes FL-74 | The server sends `referrer-policy: no-referrer`, with which browsers send `Origin: null` with the page's own forms (`src/http/site/security.ts` says so) | Change to `same-origin`, as the site and the due page did. Two tests pin the old value (`admin_auth.test.ts`, `admin_design.test.ts`); the test author changes both |
| C2 | Bind "the document's id and version" | Only `estimates` has a `version`; change orders, invoices and purchase requests have none | Bind kind, id, version (an estimate's, else 0, the house convention) **and** `updated_at` in ms. No migration |
| C3 | Change: "the old approve form is refused as changed" | `outbound_messages` has no `updated_at` | `content_sha256` is the staleness check; enough, since words, channel and address are all it shows |
| C4 | Approve an automatic message only if the hash equals the stored one | A row whose words changed is not made again (the same key is known), so it can never be approved | Offer **No** only, with "Its words have changed since it was prepared, so it cannot go." Named as a limit (FL-120); no engine change |
| C5 | The campaign's three first recipients and hash | `approveCampaignRun` takes `run_id` only, and the form on `/follow-ups` sends no hash | Optional `content_sha256` on the service, required in the form; the old button goes |
| C6 | "`Approve and send` when delivery is on" | "Sending: on" means any of four worker switches is on, so one message may still be held; and a yes given in test mode may go out later if sending is turned on within the worker's limits (`floorOf`) | Build the design's words. Under "Approve": "If sending is turned on later, it may go out then." Named (FL-121) |
| C7 | Test-mode button words | In the test drive no worker runs, so the state is always "not known" | Third wording above. Starting a worker in the test drive is not this lane |
| C8 | A message the Assistant also asks about appears once | Assistant payloads hold `message_id`, `queue_id` or `campaign_id` under six actions | Keep the item, which can be answered here; say "Your assistant is asking about this too." on it, drop the Assistant's line. A payload that cannot be read keeps its own line |
| C9 | Change edits a pending message | `src/services/visit_messages.ts` withdraws a pending visit message and writes a new one when the visit moves, so the owner's words go | Built as is: the new one is a new item with the program's words. Say so beside Change on those templates |
| C10 | Nothing about the old buttons | `/follow-ups` has `run-approve`, `send-approve`, `send-decline` | Remove these three actions and their buttons; the block links to `/approvals`. `run-cancel` stays for a run already approved |
| C11 | The list is Home's first five | Home is UI-03 | This lane ships the service with `limit`, and the page. It adds only the tab under Home |

---

### Task 1: Every page write needs this server's own Origin (closes FL-74)

**Files:**
- Create: `src/http/admin/own_origin.ts`; Test: `tests/unit/http/own_origin.test.ts`, `tests/integration/http/admin_origin.test.ts`
- Modify: `src/http/admin/app.ts`, `routes_follow_ups.ts`, `routes_resale.ts`, `routes_owner_day.ts`, `routes_office.ts`, `routes_photos.ts`; `tests/integration/http/support.ts`, `admin_auth.test.ts`, `admin_design.test.ts`, and the post helpers of `admin_follow_ups`, `admin_office`, `admin_resale`, `admin_owner_day`, `admin_job_photos`

**Interfaces — Produces:**
```ts
// src/http/admin/own_origin.ts
export function fromOwnOrigin(headers: { origin?: string | string[] | undefined; host?: string | undefined; "sec-fetch-site"?: string | string[] | undefined }): boolean;
// tests/integration/http/support.ts
export const OWN_ORIGIN = { host: "127.0.0.1:4301", origin: "http://127.0.0.1:4301", "sec-fetch-site": "same-origin" } as const;
```
Node joins a repeated `Origin` with `, `, which then does not parse as one origin: refused. `sameOriginWrite` is deleted and the `register*Routes` functions lose that parameter; the `/desk/*` inline checks go. The refusal page is `messagePage(fmt, "Refused", "This can only be sent from these pages. Go back and try again.")`.
- [ ] **Step 1 [T]: red unit tests**
```ts
const host = "127.0.0.1:4301";
test.each([
	["http://127.0.0.1:4301", host, "same-origin", true],
	["http://127.0.0.1:4301", host, undefined, true],       // a browser that sends no Sec-Fetch-Site
	["https://nick.example", "nick.example", "same-origin", true],
	["http://nick.example", "nick.example:80", "same-origin", true],
	[undefined, host, "same-origin", false],                 // FL-74
	[undefined, host, undefined, false],
	["null", host, "same-origin", false],
	["http://127.0.0.1:9999", host, "same-origin", false],
	["http://127.0.0.1:4301.evil.example", host, undefined, false],
	["http://user@127.0.0.1:4301", host, undefined, false],
	["http://127.0.0.1:4301/path", host, undefined, false],
	["ftp://127.0.0.1:4301", host, undefined, false],
	["http://127.0.0.1:4301, http://127.0.0.1:4301", host, undefined, false],
	["http://127.0.0.1:4301", undefined, "same-origin", false],
	["http://127.0.0.1:4301", "a b", "same-origin", false],
	["http://127.0.0.1:4301", host, "none", false],
	["http://127.0.0.1:4301", host, "same-site", false],
	["http://127.0.0.1:4301", host, "cross-site", false],
] as const)("origin %s at host %s, site %s: %s", (origin, h, site, expected) => {
	expect(fromOwnOrigin({ origin, host: h, "sec-fetch-site": site })).toBe(expected);
});
test("two origins given as a list are refused", () => {
	expect(fromOwnOrigin({ origin: ["http://a", "http://a"], host: "a" })).toBe(false);
});
```
- [ ] **Step 2 [T]: red integration tests.** In `admin_auth.test.ts`, the loop over the write routes additionally expects **403 with the login and no Origin**, with `origin: "null"`, with another origin, and unchanged `checksumAllTables`; the list keeps one line per POST route (12 here; Task 7 adds one). In `admin_origin.test.ts`:
```ts
test("methods nobody registered are refused too, after the login", async () => {
	for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
		expect((await fx.app.inject({ method, url: "/nowhere" })).statusCode).toBe(401);
		expect((await fx.app.inject({ method, url: "/nowhere", headers: { authorization: GOOD_AUTH } })).statusCode).toBe(403);
	}
});
test("a refused upload reads no body and writes no file", async () => { /* POST /resale/photo with a multipart body and origin http://evil.example → 403; the photos folder stays empty */ });
test("the page's own forms can work: the referrer policy lets a browser name this origin", async () => {
	const res = await fx.app.inject({ method: "GET", url: "/", headers: { authorization: GOOD_AUTH } });
	expect(res.headers["referrer-policy"]).toBe("same-origin");
});
test("no page file decides this for itself", () => {
	for (const file of readdirSync("src/http/admin")) expect(readFileSync(`src/http/admin/${file}`, "utf8")).not.toContain("sameOriginWrite");
});
```
Every existing post helper spreads `OWN_ORIGIN`. Run `pnpm vitest run tests/unit/http/own_origin.test.ts tests/integration/http/admin_origin.test.ts tests/integration/http/admin_auth.test.ts`; expected FAIL: module missing, 404 in place of 403, `no-referrer`. Commit `test: a page write needs its own origin (red)`.
- [ ] **Step 3 [I]: implement** (the second `onRequest` part after `auth.check`; header value; parameters removed). Run `pnpm vitest run tests/unit/http tests/integration/http`; expected PASS. Commit `feat: every page write needs a matching Origin (FL-74)`.

### Task 2: A message's yes binds its document; Change

**Files:** Modify `src/services/office/release.ts`, `src/services/owner/outbound_approval.ts`; Test: create `tests/integration/owner/outbound_binding.test.ts`

**Interfaces — Consumes:** `lockCarried`, `contentHash`, `act`. **Produces:**
```ts
// release.ts
export interface DocumentSeen { readonly kind: DocumentKind; readonly id: string; readonly version: number; readonly updated_at_ms: number }
export interface DocumentShown extends DocumentSeen { readonly number: number; readonly total_minor: number | null; readonly currency: string | null }
// CarriedDocument gains: readonly version: number; readonly updated_at_ms: number
export function readCarried(deps: ServiceDeps, message_ids: readonly string[]): Promise<Map<string, DocumentShown>>; // no lock
// outbound_approval.ts
interface Act { message_id: string; by: string; content_sha256?: string; /** null: shown without one. Left out: not compared. */ document?: DocumentSeen | null }
export function changeWaitingWords(deps: ServiceDeps, input: { message_id: string; by: string; content_sha256: string; body: string }):
	Promise<Result<{ message_id: string }, ApprovalError | { code: "bad_words" } | { code: "has_document" }>>;
```
`document` is compared inside `act`, after the row lock, with what `lockCarried` locked; any difference, or one side absent, is `changed`. Words: trimmed, 1 to 4,000 characters, `redactCardNumbers` finds none (else `bad_words`). Audit `outbound_message_changed` with channel, template and lengths, never words. Same words: success, no write, no audit row.
- [ ] **Step 1 [T]: red tests** (`beforeEach` and `estimate()` as in `tests/integration/office/release.test.ts`)
```ts
test("the document as it was shown is what may go; anything else is refused and writes nothing", async () => {
	await estimate();
	const [m] = await listWaitingMessages(deps);
	const seen = (await readCarried(deps, [m.id])).get(m.id);
	expect(seen).toMatchObject({ kind: "estimate", version: 1, total_minor: expect.any(Number) });
	for (const document of [null, { ...seen, version: 2 }, { ...seen, updated_at_ms: seen.updated_at_ms + 1 }, { ...seen, kind: "invoice" }, { ...seen, id: randomUUID() }])
		expect(await approveOutboundMessage(deps, { message_id: m.id, by: "owner", content_sha256: m.content_sha256, document })).toEqual({ ok: false, error: { code: "changed" } });
	expect(await deps.db.select().from(outboundApprovals)).toEqual([]);
	expect((await approveOutboundMessage(deps, { message_id: m.id, by: "owner", content_sha256: m.content_sha256, document: seen })).ok).toBe(true);
});
test("each of the four kinds is read and bound (estimate, change order, invoice, purchase request)", …);
test("Change: the new words wait, the old yes and the old no are refused as changed, the new one works", async () => {
	const m = await draft("Old words");            // draftMessage
	await must(changeWaitingWords(deps, { message_id: m.id, by: "owner", content_sha256: m.content_sha256, body: "  New words " }));
	const now = await getWaitingMessage(deps, m.id);
	expect(now?.body).toBe("New words");
	for (const go of [approveOutboundMessage, dropOutboundMessage])
		expect(await go(deps, { message_id: m.id, by: "owner", content_sha256: m.content_sha256, document: null })).toEqual({ ok: false, error: { code: "changed" } });
	expect((await auditRows(deps.db, "outbound_message_changed")).map((r) => JSON.stringify(r.data)).join()).not.toContain("words ");
});
test.each(["", "   ", "x".repeat(4001), `Pay with ${TEST_CARD}`])("words that cannot be used: %#", …); // bad_words, row unchanged
test("Change on a message with a document, on one not waiting, on one not there, with an old hash", …); // has_document, not_waiting, not_found, changed
test("a caller that gives no document is served as before", …); // releaseAll(deps) still releases an estimate
```
Run `pnpm vitest run tests/integration/owner/outbound_binding.test.ts`; expected FAIL: `readCarried` and `changeWaitingWords` are not exported. Commit `test: a yes binds the document, and Change (red)`.
- [ ] **Step 2 [I]: implement.** Run that file, `tests/integration/office`, `tests/integration/delivery`, `tests/integration/owner`; expected PASS. Commit `feat: a yes binds its document; the words of a waiting message can be changed`.

### Task 3: An automatic message: full address, hash worked out again

**Files:** Create `src/services/follow_ups/waiting.ts`; modify `src/services/follow_ups/assemble.ts`; Test: create `tests/integration/follow_ups/waiting.test.ts`

**Interfaces — Consumes:** `loadContext`, `rebuild` (`run.ts`), `candidateOf`, `hashClaimPayload`, `sha256Hex`, `approveSend`, `declineSend`, `offerKindOf`, `INVOICE_TRIGGER`. **Produces:**
```ts
// assemble.ts: the same four parts the planner hashes (message, to, sender, template_version); not a function of the time of day
export function payloadShaNow(ctx: FollowUpContext, d: Draft, to: Addressed): string | null;
// waiting.ts
export interface WaitingFollowUp {
	readonly queue_id: string; readonly trigger_id: string; readonly contact_id: string | null; readonly recipient_name: string | null;
	readonly channel: string; readonly to: string | null; readonly body: string | null;
	readonly payload_sha256: string | null;            // the stored one
	readonly can_approve: boolean;                     // worked out now and equal to the stored one
	readonly carries_money: boolean; readonly created_at: Date; readonly latest_at: Date | null;
}
export function listWaitingFollowUps(deps: ServiceDeps): Promise<WaitingFollowUp[]>; // oldest first, 200
export function approveShownFollowUp(deps: ServiceDeps, input: { queue_id: string; payload_sha256: string }): Promise<OwnerResult<{ queue_id: string }>>;
```
One row that cannot be rebuilt has `to`, `body` null and `can_approve` false; it never stops the others. `approveShownFollowUp` works the hash out again first (`not_allowed`, "The message has changed since you saw it.") and then calls `approveSend` with it. The engine compares once more at sending; that stays.
- [ ] **Step 1 [T]: red tests** (the worlds of `invoice_reminders.test.ts` and of `relationship.test.ts`, "referral")
```ts
test("the hash worked out now equals the stored one, in quiet hours too, and the address is whole", async () => {
	const [row] = await queue(w);
	const [shown] = await listWaitingFollowUps(w.deps);
	expect(shown).toMatchObject({ queue_id: row.id, payload_sha256: row.payloadSha256, can_approve: true, carries_money: true, to: person.phone });
	w.deps.clock.set(new Date("2030-01-08T07:00:00Z"));   // 02:00 in Toronto
	expect((await listWaitingFollowUps(w.deps))[0]?.can_approve).toBe(true);
});
test.each(["the address", "the template", "the business name", "the amount"])("%s changed: shown, not approvable, and a yes with the stored hash is refused", async (what) => {
	const before = (await listWaitingFollowUps(w.deps))[0];
	await change(what);
	expect((await listWaitingFollowUps(w.deps))[0]?.can_approve).toBe(false);
	const said = await approveShownFollowUp(w.deps, { queue_id: before.queue_id, payload_sha256: before.payload_sha256 });
	expect(said).toMatchObject({ ok: false, error: { code: "not_allowed" } });
	expect(await w.deps.db.select().from(sendApprovals)).toEqual([]);
});
test("its record is gone (erased contact): listed without words, only No works", …);
test("a yes here is sent once by the engine; a second yes is invalid_transition", …); // run twice, one outbox row
```
Run `pnpm vitest run tests/integration/follow_ups/waiting.test.ts`; expected FAIL: module missing. Commit `test: what an automatic message would say now (red)`.
- [ ] **Step 2 [I]: implement.** Same file, then `tests/integration/follow_ups`; expected PASS. Commit `feat: automatic messages shown as they would go now`.

### Task 4: A campaign's yes covers template, announcement and audience

**Files:** Create `src/services/follow_ups/campaign_shown.ts`; modify `src/services/follow_ups/owner_campaigns.ts`; Test: create `tests/integration/follow_ups/campaign_shown.test.ts`

**Interfaces — Produces:**
```ts
export interface CampaignShown { readonly run_id: string; readonly trigger_id: string; readonly subject: string | null; readonly audience_count: number;
	readonly templates: readonly { channel: string; body: string }[]; readonly first_names: readonly string[]; // three at most
	readonly created_at: Date; readonly lapses_at: Date; readonly content_sha256: string }
export function listPreparedCampaigns(deps: ServiceDeps): Promise<CampaignShown[]>; // status prepared, not lapsed, oldest first
export function campaignSha(db: Tx | ServiceDeps["db"], run_id: string): Promise<string | undefined>;
// owner_campaigns.ts
approveCampaignRun(deps, input: { run_id: string; content_sha256?: string }); cancelCampaignRun(deps, input: { run_id: string; content_sha256?: string });
```
The hash is `sha256Hex` of canonical JSON of: trigger id; announcement id and subject (or null); for each channel sorted, template id, version, body, status; `audience_count`; members sorted by contact then occurrence (contact, source, subject, occurrence). It is worked out in `moveRun`'s transaction after the run's lock; a difference is `not_allowed`, "The campaign has changed since you saw it."
- [ ] **Step 1 [T]: red tests** (world of `campaigns.test.ts`, announcement)
```ts
const alter = {
	"a member erased": async (w, run) => { await w.deps.db.delete(campaignRunMembers).where(eq(campaignRunMembers.contactId, run.first)); },
	"the template retired": async (w) => { await approved(w, "announcement_run", "{{business_name}}: changed {{announcement}}. Reply STOP to opt out."); },
	"the template's words": async (w) => { await w.deps.db.update(messageTemplates).set({ body: "x" }); },
	"the announcement": async (w) => { await w.deps.db.update(announcements).set({ subject: "other" }); },
	"a member added": async (w, run) => { /* insert one more campaign_run_members row */ },
};
test.each(Object.entries(alter))("%s: the shown hash is refused, nothing moves", async (_n, change) => {
	const [shown] = await listPreparedCampaigns(w.deps);
	await change(w, …);
	for (const go of [approveCampaignRun, cancelCampaignRun])
		expect(await go(w.deps, { run_id: shown.run_id, content_sha256: shown.content_sha256 })).toMatchObject({ ok: false, error: { code: "not_allowed" } });
	expect((await runs(w))[0]?.status).toBe("prepared");
});
test("the hash is the same twice, does not follow row order, and an unchanged run is approved", …);
test("without a hash the assistant's own call works as before; a lapsed run is not listed", …); // RUN_LIFE_MS
test("the first three recipients are names, and a nameless one reads 'No name'", …);
```
Run that file; expected FAIL: module missing. Commit `test: a campaign's yes covers what was shown (red)`.
- [ ] **Step 2 [I]: implement.** Run `tests/integration/follow_ups`, `tests/integration/owner`; PASS. Commit `feat: a campaign's yes covers its words and audience`.

### Task 5: Each row's own delivery record (FL-119)

**Files:** Create `src/services/delivery/shown.ts`, `src/domain/delivery/shown_words.ts`; modify `src/http/admin/view_follow_ups.ts`, `view_functions.ts`, `pages.ts` (as merged); Test: create `tests/unit/domain/delivery/shown_words.test.ts`, `tests/integration/delivery/shown.test.ts`; modify `tests/integration/http/admin_follow_ups.test.ts`

**Interfaces — Produces:**
```ts
export interface ShownDelivery { readonly state: DeliveryState; readonly at: Date } // updated_at
export const outboundKey = (message_id: string) => `outbound:${message_id}`; export const followUpKey = (outbox_id: string) => `follow_up:${outbox_id}`;
export function deliveriesOf(deps: ServiceDeps, keys: readonly string[]): Promise<Map<string, ShownDelivery>>; // by the unique key; [] reads nothing
export function shownDeliveryWords(state: DeliveryState | undefined): string;
```
Words: none "Prepared"; `sending` "Being sent"; `retry` "Waiting to be tried again"; `sent` "Sent"; `delivered` "Delivered"; `undelivered` "Not delivered"; `failed` "Could not be sent"; `unknown` "Not known whether it went out"; `blocked` "Held back". A row's own record decides its words; `readRunning` decides only the page's "Sending:" line. The fixed `SIMULATED_LABEL` pill goes from "Waiting and sent", the outbox message page and the functions' evidence; `simulatedPill()` is deleted when unused.
- [ ] **Step 1 [T]: red tests**
```ts
test("a word for every state, none of them a claim the pages may not make", () => {
	for (const state of [...DELIVERY_STATES, undefined]) {
		expect(shownDeliveryWords(state)).not.toBe("");
		expect(claimsAboutSending(`<p>${shownDeliveryWords(state)}</p>`)).toEqual([]);
	}
	expect(new Set([...DELIVERY_STATES].map(shownDeliveryWords)).size).toBe(DELIVERY_STATES.length);
});
test.each(["off", "on", "not_known"] as const)("sending %s: a delivered row reads Delivered, its neighbour with no record reads Prepared", …); // /follow-ups, /follow-ups outbox message page, /functions/:n
test("two hundred rows are read with one query, and no key reads nothing", …);
```
Run the three files; expected FAIL: modules missing, the fixed label. Commit `test: each row says what became of it (red)`.
- [ ] **Step 2 [I]: implement.** PASS; commit `feat: pages read each row's own delivery record (FL-119)`.

### Task 6: The list

**Files:** Create `src/services/office/approvals_types.ts`, `src/services/office/approvals.ts`; Test: create `tests/integration/office/approvals.test.ts`

**Interfaces — Consumes:** Tasks 2 to 5; `getAssistantView` (`src/services/owner_day/assistant_view.ts`), `ownerAgentApprovals` (read only), `resaleDesk(...).requests_waiting`, `listProposals(deps, "proposed")`. **Produces:**
```ts
// approvals_types.ts: what src/cli/admin_server.ts injects; structurally the functions of src/services/owner/outbound_approval.ts
export interface MessagePort { list(): Promise<readonly WaitingWords[]>; approve(i: MessageAnswer): Promise<AnswerResult>; drop(i: MessageAnswer): Promise<AnswerResult>;
	change(i: { message_id: string; content_sha256: string; body: string }): Promise<AnswerResult> }
export type ApprovalKind = "message" | "follow_up" | "campaign" | "buyer_request" | "proposed_fact" | "assistant";
export interface ApprovalItem { readonly kind: ApprovalKind; readonly id: string; readonly group: 0 | 1 | 2; readonly created_at: Date; readonly expires_at: Date | null;
	readonly assistant_asks: boolean; readonly if_nothing: string; readonly link: string | null; /* plus the kind's own fields, a discriminated union */ }
export interface Approvals { readonly items: readonly ApprovalItem[]; readonly total: number; readonly failed: readonly string[] }
// approvals.ts
export function listApprovals(deps: ServiceDeps, ports: { messages?: MessagePort }, options?: { limit?: number }): Promise<Approvals>;
```
Documents come from `readCarried` (Task 2). No port: `failed` has "messages" (fails closed). Group 0, money: a message with a document, a follow-up with `carries_money`, a buyer request. Group 1: other messages, follow-ups, campaigns, proposed facts. Group 2: Assistant. Within a group oldest first, then id. `if_nothing` words: message "It waits here and does not go out."; follow-up "It waits here." plus, with `latest_at`, "Too late after <time>."; campaign "It lapses on <day>."; Assistant "It lapses at <time>."; buyer request and fact "It waits." (times are handed as Dates; the view speaks them). Six readers, each in its own try/catch; the log gets a kind (`describeFailure`), never words. Assistant duplicates by C8: actions `outgoing_release`, `outgoing_drop` → `message_id`; `release_message`, `drop_message` → `queue_id`; `start_campaign`, `cancel_campaign` → `campaign_id`.
- [ ] **Step 1 [T]: red tests**
```ts
test("money first, then messages, then the assistant; oldest first in each", async () => {
	// seeded newest-first on purpose: assistant line, plain draft, estimate message, buyer request, campaign, proposed fact, second plain draft
	expect((await list()).items.map((i) => [i.kind, i.group])).toEqual([["buyer_request", 0], ["message", 0], ["message", 1], ["campaign", 1], ["message", 1], ["proposed_fact", 1], ["assistant", 2]]);
});
test.each([["outgoing_release", "message_id"], ["outgoing_drop", "message_id"], ["release_message", "queue_id"], ["drop_message", "queue_id"], ["start_campaign", "campaign_id"], ["cancel_campaign", "campaign_id"]] as const)(
	"%s about a listed item: one item, marked; about another id: its own line", async (action, field) => { … expect(items.filter((i) => i.kind === "assistant")).toHaveLength(0); expect(target.assistant_asks).toBe(true); });
test.each(["not json", "[]", "null", '{"message_id":7}', '{"args":{"message_id":"x"}}'])("an unreadable assistant payload %s keeps its own line and stops nothing", …);
test("an answered or lapsed assistant line is not listed and hides nothing", …);
test.each(["messages", "automatic messages", "campaigns", "buyer requests", "new facts", "the assistant"])("%s cannot be read: named as failed, the rest is listed", …);
test("no port: messages failed, never an empty list", async () => { expect((await listApprovals(deps, {})).failed).toEqual(["messages"]); });
test("limit cuts the items and total counts all; 201 messages say there may be more", …);
test("erased contact, 4000 characters of markup, no name: listed", …);
```
Run that file; expected FAIL: module missing. Commit `test: one list of what waits (red)`.
- [ ] **Step 2 [I]: implement.** PASS; `pnpm boundaries` passes; commit `feat: one list of what waits for the owner`.

### Task 7: `/approvals`, its answers, one queue only

**Files:** Create `src/http/admin/routes_approvals.ts`, `approval_actions.ts`, `view_approvals.ts`; modify `app.ts`, `pages.ts`, `places.ts`, `follow_up_actions.ts`, `view_follow_ups.ts`, `src/cli/admin_server.ts`, `src/cli/ui_preview.ts`; Test: create `tests/integration/http/admin_approvals.test.ts`; modify `admin_auth.test.ts` (one POST route more), `admin_follow_ups.test.ts`, `tests/unit/http/admin_places.test.ts`, the preview test's file list

**Interfaces — Produces:**
```ts
// app.ts: AdminAppDeps gains readonly messages?: MessagePort;
// routes: GET /approvals; GET /approvals/message/:id (the Change form; 404 when not waiting or it has a document); POST /approvals/:kind/:answer
export const APPROVAL_ANSWERS: ReadonlyMap<string, ApprovalAnswer>; // exactly the seven below
```
| Path after `/approvals/` | Strict fields (all required) | Calls |
|---|---|---|
| `message/approve`, `message/drop` | `id`, `content_sha256`, `document` (`none` or `kind:uuid:version:ms`), `from` | `MessagePort.approve`, `.drop` |
| `message/change` | `id`, `content_sha256`, `body`, `from` | `.change` |
| `follow-up/approve`, `follow-up/decline` | `id`, `payload_sha256`, `from` | `approveShownFollowUp`, `declineSend` |
| `campaign/approve`, `campaign/cancel` | `id`, `content_sha256`, `from` | `approveCampaignRun`, `cancelCampaignRun` |

`from` is `home` or `approvals`, and decides the 303 target (`/` or `/approvals`); no address from the form is followed. Unknown path: 404. Fields that do not fit: 422, "The form was not complete. Look again." `changed` and `not_allowed` about a change: 409, the list again with "This changed since you saw it. Look again." `not_waiting`, `invalid_transition`, a cancelled run: 409, the list again with "Already answered." `document_refused`, other `not_allowed`: 422 with the service's words. `not_found`: 404. Links: buyer request `/resale`, proposed fact `/unanswered` (it lists the proposal and says where it is confirmed), Assistant `/assistant`. Below the list, "Lately answered": the last ten messages and follow-ups answered, each with `shownDeliveryWords`. `admin_server.ts` builds the port from `outbound_approval.ts` (`by: "owner"` is set there, never from the form). Tab: `tab("/approvals", "Approvals", "What waits for your yes")` second under Home. `ui_preview.ts`: the page joins the list and the preview's app gets the port.
- [ ] **Step 1 [T]: red tests** (app built with the real owner functions as port; `watchWords(8)`)
```ts
test("every answer needs its hash: a form without it writes nothing", async () => {
	const before = await checksumAllTables(deps);
	for (const [path, fields] of withoutHash) expect((await post(`/approvals/${path}`, fields)).statusCode, path).toBe(422);
	expect(await checksumAllTables(deps)).toEqual(before);
});
test("two clicks on Approve: one approval, one audit row, the second says Already answered", async () => {
	const form = formOf(await get("/approvals"), "message/approve");
	expect((await post("/approvals/message/approve", form)).statusCode).toBe(303);
	const again = await post("/approvals/message/approve", form);
	expect(again.statusCode).toBe(409);
	expect(again.body).toContain("Already answered.");
	expect(await deps.db.select().from(outboundApprovals)).toHaveLength(1);
	expect(await auditRows(deps.db, "outbound_message_approved")).toHaveLength(1);
});
test("Approve after No, No after Approve, and an answer the Assistant gave first: Already answered, nothing moves", …);
test("a stale form (words changed, document re-versioned, campaign altered, follow-up's facts moved) is refused and the list is shown again", …); // 409, 'This changed since you saw it. Look again.', nothing written
test("Change is offered only without a document; the old form is then refused", …);
test.each([["off", "Approve", false], ["on", "Approve and send", false], ["not_known", "Approve", true]] as const)("sending %s: the button reads %s", async (state, label, warned) => {
	await setWorker(state);
	const page = (await get("/approvals")).body;
	expect(buttonsOf(page, "message/approve")).toEqual([label]);
	expect(page.includes("Sending: not known, so it may go out.")).toBe(warned);
});
test("a message whose port fails: 'Could not load messages', the rest shown, status 200", …);
test("buyer requests, facts and assistant lines are links; no form on the page posts about them, and no owner_agent table changed", …);
test("markup in a body, a name and a subject is shown as text; a from that is an address is 422", …);
test("no page but /approvals offers an approval: /follow-ups has none of run-approve, send-approve, send-decline, and those posts are 404", …);
test("nothing approves two things: one form, one id", () => { /* every form on the page has exactly one hidden id */ });
```
Run `pnpm vitest run tests/integration/http/admin_approvals.test.ts`; expected FAIL: 404 in place of the page. Commit `test: the approvals page (red)`.
- [ ] **Step 2 [I]: implement.** Run `tests/integration/http`, `tests/unit/http`, `tests/integration/cli`, `pnpm boundaries`; PASS. Commit `feat: one approvals page`.
- [ ] **Step 3 [I]: read the screenshots** of `pnpm ui:preview` for `/approvals` in light and dark, 390 and 1440 wide; both themes' contrast test passes.

### Task 8: The database's own proof

**Files:** Create `tests/postgres/approvals_race.pgtest.ts` (world and office grants as in `deliver_approve_role.pgtest.ts`)
- [ ] **Step 1 [T]**
```ts
test("as the office role: list, approve with a document, drop, change, approve a campaign and a follow-up; no owner_agent row can be written", …);
test("eight approvals of one message at once: one ok, seven not_waiting, one outbound_approvals row, one audit row", async () => {
	const said = await Promise.all(Array.from({ length: 8 }, () => approveOutboundMessage(w.deps, seen)));
	expect(said.filter((s) => s.ok)).toHaveLength(1);
	expect(said.filter((s) => !s.ok && s.error.code === "not_waiting")).toHaveLength(7);
});
test("Approve against Change at once: either the new words wait, or the old were approved; never an approval of words not shown", …);
test("Approve against Drop, and Approve against a new version of its estimate: no deadlock, one outcome", …); // lock order: document, then message
test("eight campaign approvals at once: one", …);
```
Run `pnpm test:pg tests/postgres/approvals_race.pgtest.ts`. These should pass once Tasks 2 to 7 are in; a failure goes back to [I]. Commit `test: approvals under real connections`.

### Task 9: Documents, gate, security review

- [ ] **Step 1 [I]:** `docs/limitations.md`: FL-74 and FL-119 closed with their proving commands; FL-120 (C4), FL-121 (C6), FL-122 (C9) (the next free numbers when this was written; check at merge), and the named limit of Task 1 (a name that resolves to this server is accepted as its own origin; the browser's login is kept per origin, so it has none there). `docs/runbooks/operations.md`: what `/approvals` shows; a tool that posts must send `Origin`. `src/cli/ui_preview.ts` comment. Session log. Commit by explicit path.
- [ ] **Step 2 [I]: gate.** `pnpm check`, then `pnpm test:pg`; record counts in the session log.
- [ ] **Step 3 [R]: review** against "Review Focus", by breaking each: remove the hook, the document comparison, the recomputed hash, the campaign hash, one try/catch; each removal must turn a test red. Report to `stages/07_review/output/`.
- [ ] **Step 4:** Bobby's signed-in walk stays his (an agent may not sign in). State claimed: implemented and tested in simulation.

## Self-review

Coverage: table of section 6, each row: message (2, 6, 7), automatic (3), campaign (4), buyer request, fact, Assistant (6, 7 as links). Order, duplicates, expiry, failing source (6). Change, double click, stale form, button words (7). FL-74 (1). FL-119 (5). Races (8). Home's first five: `listApprovals(..., { limit: 5 })` and `from=home` (7). No migration was found to be needed. Types are used as first declared. `…` in a test list stands for a body whose assertion is stated in its title or beside it; the test author writes it out.

## Coordinator's rulings (2026-11-25; these govern)

- FL-74 by a matching `Origin`; every other recommended ruling stands. Button words: "Approve and send" only when the state is `on` and that message's own
  switch is on as far as the worker recorded; where it cannot be known, "Approve" with the line "Sending: not known". Beside "Approve" in test mode: "It may
  go out later if sending is turned on."

### Second rulings (2026-11-25, after the tests of tasks 1 to 8; these replace the button words above)

1. The button always reads "Approve". The line beside it: on, "Sending: on. This may go out."; off, "Test mode: nothing is sent. It may go out later if
   sending is turned on."; not known, "Sending: not known". The line and the foot agree. No migration.
2. A cancel from `/approvals` acts on a prepared run only; otherwise 409 "Already answered."
3. A message withdrawn because its estimate was changed: 409, "The estimate was changed, so this message was withdrawn.", with a link to the estimate;
   nothing written.
4. After `latest_at` an automatic message cannot be approved (`not_allowed`).
5. Delivery records that cannot be read: "Not known whether it went out".
6. A dropped message is never "Prepared" under "Lately answered".
7. Words sent back unchanged with a browser's CRLF are the same words.
8. A No whose hash is stale is refused as changed and the item is shown again, like a yes. A NUL or another control character (except line breaks) in
   new words is refused with 400 and words, nothing written. C9's sentence is shown beside Change on a visit message. "Prepared" stays in "Last
   decision" and "Waiting to go" where the delivery record does not say more.
9. `Approvals` gains `may_be_more: boolean`. The plan errors in the session log of the lane are accepted.

Names the tests give to these: `WaitingFollowUp.shown_sha256: string | null` (worked out now; null without words) and
`declineShownFollowUp(deps, { queue_id, shown_sha256 })` in `waiting.ts`; the decline form carries it in `payload_sha256`, `none` for null. C9's sentence: "If
the visit moves, this message is withdrawn and a new one is made, without your words."
