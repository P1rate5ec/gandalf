# Wave 1 design: "it tells me and I can act"

Status: approved by Bobby (2026-11-25, in chat: "approve"), with Q1 to Q5 as answered in section 12 (D-103). Builder check done. Nothing built. Plan: `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md`
(approved, D-100). Trial: `docs/research/2026-11-25-ui01-astryx-trial.md` (UI-01 done: hybrid holds). Items: UI-02, UI-03,
F-01 to F-04. Wave 1 merges only after the recorded gate passes (D1).

## 1. Intent

The owner is a contractor, on a phone between jobs and at a desk in the evening. Today the pages count things in an
engineer's words and offer nothing to do. After wave 1 the owner opens one page, sees what needs them, and deals with it there, or is one tap from where it is dealt with;
follow-ups run without them; every call leaves a plain note.

**Goals:** six places; Home with actions; one approvals queue; a note per call; follow-ups on a clock; tasks, leads and contacts
editable. **Non-goals:** Inbox threads, job stages, schedule grid, live Assistant, customer acceptance, phone reach (wave 2);
any change to the 30 functions; merging the two owner programs' sign-in. **It fails if** an approval is answered without
its exact words on screen, a note states something not on record, or the pages need script.

## 2. Constraints

Record pages keep `default-src 'none'` (no script). No new package in the repository in wave 1. Two worlds stay apart; the
import-boundary check passes unchanged in strength. Every write: same-origin POST, strict schema, service function, audit row,
redirect. The inspection server runs as the office database role and cannot write `owner_agent_*` (deliberate). All in
simulation. "Test mode: nothing is sent" shows only when the delivery worker has recorded that it is off; while its state is unknown the
page says "Sending: not known" (the worker's settings decide, and they are not the page's). Pages reach owner services through `src/services/office`
or by injection from `src/cli/admin_server.ts`, never by importing `src/services/owner` (`scripts/import_boundaries/direct.ts`).
Before F-03 or F-04 merges, every page write needs a form token or a matching Origin (closes FL-74): a missing `Sec-Fetch-Site` passes
today and the login is sent by the browser on its own. Card lane `f-card` merges first (F-01 reads
phone fields).

## 3. Approaches

| Question | Ways | Picked |
|---|---|---|
| Interface | full React; own pages with Astryx values; hybrid | Hybrid (Bobby, D2). In wave 1 that is own pages with Astryx values; React arrives with UI-06 |
| Use Astryx parts rendered on the server for record pages | real parts, or our markup with its values | Our markup (my call): the trial found its shell has no phone menu without script, and 24 test files would hang on a Beta |
| Where the clock runs (F-02) | in the delivery worker; in the inspection server; its own process | Own process `pnpm clock`, office role (my call). The worker has the public role and a network; a page server should not do timed work |
| Call note (F-01) | a model writes it; code builds it from records | Code (approved plan) |

## 4. UI-02: shell and look

**Places** (routes; old addresses keep working):

| Place | Route | Sub-tabs (existing pages) |
|---|---|---|
| Home | `/` | Tasks, Approvals, Unanswered questions |
| Inbox | `/calls` | Calls, Contacts, Inquiries (`/resale/inquiries`) |
| Schedule | `/appointments` | Appointments |
| Jobs | `/jobs` | Leads, Estimates, Jobs, Suppliers |
| Money | `/money` | Money, Invoices, Sales |
| Shop | `/resale` | Resale desk, Stock, Buying, Products, Offers |
| Assistant (button, every page) | `/assistant` | Activity, Computer (`/desk`) |
| Settings (gear) | `/settings` (new list page) | Automatic messages (`/functions`, `/follow-ups`), Price book |

Desk: left rail with the six places, then Assistant and Settings. Phone (under 768 px): fixed bottom bar Home, Inbox, Assistant,
Jobs, More; `/more` is a plain list of every place and tab. No script anywhere. Every list page is at most two taps from Home; a record (a call, a contact) is three.

**Look.** One token file, `src/domain/design/tokens.ts` (values from Astryx `packages/core/src/theme/tokens.stylex.ts` and
`packages/themes/neutral/src/neutralTheme.ts`, MIT notice in its header), used by the record pages and the owner page; the public
site takes it in wave 2 (my call). Light and dark by `light-dark()` following the device. System fonts; 14 px desk, 16 px touch;
4 px steps; radii 4, 8, 12; 36 px controls, 44 px on touch; borders before shadows; motion 125 ms, off when asked. One filled
button per group. States always colour plus a word. Removed: glows, grid, arcs, corner ticks, wide-spaced capitals, "Inspection",
"read-only", "turns", the UTC heat map, count tiles.

**Words.** A list in one file maps internal words to the owner's ("turn" is not shown; "tool call" becomes a step under "Details";
"outbox" becomes "waiting to go"). A test renders every preview page and fails on a banned word outside "Details". Times in the
business time zone; when it is unset the page says "time zone not set" beside the time. The call page puts the note first,
then who and number, then the transcript (words only), then Details (timings, audit).

**Bars.** Contrast 4.5:1 in both themes; keyboard for everything; visible focus; no sideways scroll at 320; a page under 60 KB
compressed. Known faults fixed here: timestamps overrun the call facts card.

## 5. UI-03: Home

```
Needs you (4)
 ! Urgent. Maria Lopez, burst pipe. 8:14.   [Call back] [Done]
 > Text to J. Chen: "Your estimate..."      [Approve] [No] [Open]
 - Callback asked. D. Park, 416 555 0107.   [Call back] [Done]
 ? Asked 3 times: "Do you do roofing?"      [Answer]
Today        2 visits (10:00 Lopez, 14:00 Chen)
Goes out     3 follow-ups today, next 10:00             [See]
Since yesterday   9 calls, 2 booked, 1 missed, 1 texted back
```

Order: urgent not acknowledged; then approvals; then every open task (due ones first, then oldest; a task that only repeats an approval is left
out); then unanswered questions. Most tasks have no due date, so filtering by date would hide leads. At
most 20 lines, then "See all". "Call back" is a `tel:` link. Urgent means an unacknowledged alert or an open urgent task (either can exist alone). "Done" on one opens a plain second page ("Close this
urgent item?"); its yes acknowledges and closes in one transaction. "Answer" records the owner's words as a proposed fact; confirming
it stays on the Assistant page, one link away (Q3 below). Empty state: "Nothing needs you." A source that fails to load shows "Could not load
approvals" in its place and Home still opens; it never reads as empty.

## 6. F-04: one approvals queue (`/approvals`, first five on Home)

| Kind | Comes from | Shown | Answered by |
|---|---|---|---|
| Message | `outbound_messages` pending | to, channel, exact words, document link | `approveOutboundMessage` / `dropOutboundMessage`, always with the shown `content_sha256` |
| Automatic message | follow-up queue awaiting approval | full address and exact words; the hash is worked out again as the page is made, and Approve is offered only if it equals the stored one (today the address is masked and a mismatch is lost silently at send) | `approveSend` with that hash / `declineSend` |
| Campaign | prepared run | audience count, template words, first three recipients | `approveCampaignRun` with a new hash of template, announcement and audience / `cancelCampaignRun` |
| Buyer request, proposed fact | resale desk, unanswered questions | one line | a link to its page (Q2 below) |
| Assistant action (computer steps too) | owner agent | one-line summary, expiry | a link to the Assistant page (my call: this server's database role must not write those records) |

The desk page's computer-step list is always empty in the running product (nothing submits to it), so it is not a source. A message the Assistant is also asking about
appears once. Hashes are required in the new forms, and a message that carries a document binds the document's id and version too (today only its words
are bound). Sorted: carries money first, then messages, then the Assistant; oldest first. Each says what happens if you do nothing,
and its expiry where it has one. `[Change]` appears only for a message without a document: it edits the words while pending and
shows the item again; the old approve form is then refused as changed. Two clicks give one approval; a second says "Already
answered". The button reads "Approve" in test mode and "Approve and send" when delivery is on. Nothing is approved in bulk.

## 7. F-01: a note after each call

Code builds it, on read, from saved records; nothing new is stored for the page:
`Maria Lopez (confirmed on this call). Construction inquiry. Booked Thu 10:00. Urgent. Call back 416 555 0107 (confirmed on this call).`

Rules: name and number are marked "confirmed on this call" from that call's own committed confirmations (by `call_id`), so a later call or edit does not change an old note; else "not confirmed", or "number they called from" (caller ID is not identity). "What they
wanted" is the lead's kind (construction inquiry, product, general), a configured service name only when the stored job type equals exactly one, a product by its catalogue name, or the task kind. The stored job
type itself is model-written text and is never shown as the note. With none, "Left no request". Names are stripped of links and control characters and cut at 60. Outcome from bookings, moves, cancels, tasks, transfers. A withdrawn number is never shown. Last line: what
waits for the owner, or "Nothing for you to do". A call with no caller words is "Missed call from ..."; when its words were erased by retention, "No longer kept". Only ended calls; seeded and simulated calls are labelled.

**Text to the owner:** a new delivery source `call_note`, off by default, one per call, sent at least 60 s after the call ended, only
to the owner's own address (`alert.first`) and only if allow-listed; simulated calls never send; its own cap (50 in a rolling 24 hours; customers' caps do not count it), then one
"more calls, open the app". By text message only, not WhatsApp (Q4 below). The urgent alert is never delayed: its first text stays as today
and its reminders to `alert.first` add the note (D4, Q-51); `alert.second` keeps today's text. The new source needs migration 0019. Sending needs a messaging account (Bobby's); wave 1 proves it with the fake sender.

## 8. F-02: the clock

`pnpm clock`: every 60 s one `runFollowUps` pass; a pass that says `more` runs again at once, at most ten times. It needs `DATABASE_URL` (two processes cannot share
the embedded database). One clock at a time: an advisory lock on a dedicated session; a second clock, or a lost session, exits with a clear line. A failed pass is logged by kind, waits 60 s, 120 s, up to
10 min, and never stops the process. Unreadable switches count as a failed pass. A pass that did nothing
writes no audit row (today every pass writes one: about 1,440 a day, in a table that cannot be trimmed). New table `process_heartbeats` (name, last_ok_at, last_error_kind, updated_at,
a state word for the delivery worker), migration 0018; the public role may write only the worker's own row, which the grants and a test must show. Home and Automatic messages show "Last ran 2 minutes ago", or a warning after 10 minutes without a good pass, or
"The clock is not running". In the test drive the same loop runs inside its follow-ups process, because its movable
clock lives in that process's memory. All functions still ship off; a clock with nothing on queues nothing new, but it does carry out rows queued earlier. "Run now" stays.

## 9. F-03: edit from the page

**F-03a. Tasks and leads.** Tasks: Done and Cancel (the machine has no way back from either, so there is no Reopen; "Add a task" covers it).
Urgent as in section 5. Leads: one button per single step the machine allows the owner; a refusal says which detail is missing and raises no task.
"Quoted" is not a button: it comes from a sent estimate (Q5 below).

**F-03b. Contacts, last in the wave, with its own short design before code.** Name, phone, email; addresses are separate site records and
wait for wave 2. What the check proved it must handle: new columns for "corrected by the owner" (clearing the verified mark lets any later
call overwrite it; setting it falsely says the caller confirmed it); a changed phone resets ownership and verification, takes the phone
lock, and checks both stored forms, or the new number's callers would be taken for this person; a number another record
holds is refused, never merged; call consent has no address today, so a changed phone or email must void consent until recorded again;
drafts to the old address are withdrawn by the drop path (so documents come back) and queued rows cancelled; the old address is kept
in an erasable record, or erasing the person would miss their old calls and deliveries. Audit names fields, never values. Every form carries the row's
`updated_at`; a stale one is refused and shown again.

## 10. Order, roles, proof

| Step | Items | Roles | Depends |
|---|---|---|---|
| 1 | UI-02 | builder + reviewer who reads screenshots (light/dark, 390/1440) | gate |
| 2 | F-02 (migration 0018) | three roles (authority) | gate; parallel with 1 |
| 3 | form token or Origin check, then F-04 | three roles (authority, money) | 1 |
| 4 | F-03a | three roles (authority) | 1, form token |
| 5 | F-01 (migration 0019) | three roles (personal data) | card lane, 2; parallel with 3 and 4 |
| 6 | UI-03 | three roles (authority) | 3, 4, 5 |
| 7 | F-03b (migration 0020) | three roles (personal data) | its own design; 4 |

Each lane: failing tests first (opus), a different implementer (opus), independent review; own worktree. One schema lane at a time,
in the order shown; each new column has a retention entry. Acceptance is the plan's "Passes when" column plus: every banned word
test, both themes' contrast, a double submit of every form, a stale form, a source that fails on Home. End state claimed:
implemented and tested in simulation. Bobby's signed-in walk stays his.

## 11. Left to the builder

Markup and class names; file split under the repository's size rules; icons; exact wording inside the rules; tab styling.

## 12. Questions for Bobby, with my answers

| # | Question | My answer |
|---|---|---|
| Q1 | You correct a customer's number; later the caller confirms a different one on a call. Which wins? | Yours stays; the caller's is kept as a task for you to look at |
| Q2 | Buyer requests and new facts also wait for your yes. Answer them in the queue, or show them there with a link? | A link in wave 1 |
| Q3 | "Answer" on an unanswered question: you type it on Home and confirm it on the Assistant page. Fine for now? | Yes; confirming changes what callers are told, so it keeps its own step |
| Q4 | May a call note with a name and number go over WhatsApp? | Text message only for now |
| Q5 | May a lead be marked "quoted" by hand, with no estimate on file? | No; only a sent estimate does it |
