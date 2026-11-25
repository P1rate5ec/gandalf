# Wave 1 design: "it tells me and I can act"

Status: draft for Bobby's approval. Nothing built. Plan: `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md`
(approved, D-100). Trial: `docs/research/2026-11-25-ui01-astryx-trial.md` (UI-01 done: hybrid holds). Items: UI-02, UI-03,
F-01 to F-04. Wave 1 merges only after the recorded gate passes (D1).

## 1. Intent

The owner is a contractor, on a phone between jobs and at a desk in the evening. Today the pages count things in an
engineer's words and offer nothing to do. After wave 1 the owner opens one page, sees what needs them, and deals with it there;
follow-ups run without them; every call leaves a plain note.

**Goals:** six places; Home with actions; one approvals queue; a note per call; follow-ups on a clock; tasks, leads and contacts
editable. **Non-goals:** Inbox threads, job stages, schedule grid, live Assistant, customer acceptance, phone reach (wave 2);
any change to the 30 functions; merging the two owner programs' sign-in. **It fails if** an approval is answered without
its exact words on screen, a note states something not on record, or the pages need script.

## 2. Constraints

Record pages keep `default-src 'none'` (no script). No new package in the repository in wave 1. Two worlds stay apart; the
import-boundary check passes unchanged in strength. Every write: same-origin POST, strict schema, service function, audit row,
redirect. The inspection server runs as the office database role and cannot write `owner_agent_*` (deliberate). All in
simulation; "Test mode: nothing is sent" shows whenever real delivery is off. Card lane `f-card` merges first (F-01 reads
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
Jobs, More; `/more` is a plain list of every place and tab. No script anywhere. Every preview page is at most two taps from Home.

**Look.** One token file, `src/http/shared/design/` (values from Astryx `packages/core/src/theme/tokens.stylex.ts` and
`packages/themes/neutral/src/neutralTheme.ts`, MIT notice beside it), used by the record pages and the owner page; the public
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

Order: urgent not acknowledged; then approvals; then tasks due or overdue; then open callbacks; then unanswered questions. At
most 20 lines, then "See all". "Call back" is a `tel:` link. "Done" on an urgent item acknowledges the alert and closes the task
after a second, plain page ("Close this urgent item?"), because closing an urgent task needs the owner's yes
(`completeOwnerTask`, `urgent_approved`). Empty state: "Nothing needs you." A source that fails to load shows "Could not load
approvals" in its place and Home still opens; it never reads as empty.

## 6. F-04: one approvals queue (`/approvals`, first five on Home)

| Kind | Comes from | Shown | Answered by |
|---|---|---|---|
| Message | `outbound_messages` pending | to, channel, exact words, document link | `approveOutboundMessage` / `dropOutboundMessage`, always with the shown `content_sha256` |
| Automatic message | follow-up queue awaiting approval | same | `approveSend` with shown `payload_sha256` / `declineSend` |
| Campaign | prepared run | audience count, template words, first three recipients | `approveCampaignRun` / `cancelCampaignRun` |
| Computer step | desk (memory) | step summary, session | existing desk route |
| Assistant action | owner agent | one-line summary, expiry | a link to the Assistant page (my call: this server's database role must not write those records) |

Sorted by kind (carries money first, then messages, then computer steps), oldest first. Each says what happens if you do nothing,
and its expiry where it has one. `[Change]` appears only for a message without a document: it edits the words while pending and
shows the item again; the old approve form is then refused as changed. Two clicks give one approval; a second says "Already
answered". The button reads "Approve" in test mode and "Approve and send" when delivery is on. Nothing is approved in bulk.

## 7. F-01: a note after each call

Code builds it, on read, from saved records; nothing new is stored for the page:
`Maria Lopez (confirmed). Plumbing repair. Booked Thu 10:00. Urgent. Call back 416 555 0107 (confirmed).`

Rules: name and number are marked confirmed, or "not confirmed", or "number they called from" (caller ID is not identity). "What they
wanted" comes from the lead's service, product request or task kind by their configured names, never free text or a model's words; with
none, "Left no request". Outcome from bookings, moves, cancels, tasks, transfers. A withdrawn number is never shown. Last line: what
waits for the owner, or "Nothing for you to do". A call with no caller words is "Missed call from ...".

**Text to the owner:** a new delivery source `call_note`, off by default, one per call, sent at least 60 s after the call ended, only
to the owner's own address (`alert.first`) and only if allow-listed; simulated calls never send; a daily cap (default 50), then one
"more calls, open the app". The urgent alert to `alert.first` gains the same line (D4, Q-51); `alert.second` keeps today's
text without name or number. Sending needs a messaging account (Bobby's); wave 1 proves it with the fake sender.

## 8. F-02: the clock

`pnpm clock`: every 60 s one `runFollowUps` pass; a pass that says `more` runs again at once, at most ten times. One clock at a
time (PostgreSQL advisory lock; a second one exits with a clear line). A failed pass is logged by kind, waits 60 s, 120 s, up to
10 min, and never stops the process. New table `process_heartbeats` (name, last_ok_at, last_error_kind, updated_at), migration 0018,
office role only. Home and Automatic messages show "Last ran 2 minutes ago", or a warning after 10 minutes without a good pass, or
"The clock is not running". The test drive starts it and it uses the test drive's movable clock. All functions still ship off, so a
running clock with nothing on does nothing. "Run now" stays.

## 9. F-03: edit from the page

Tasks: Done, Cancel, Reopen, per `canTransitionTask`; urgent as in section 5. Leads: stage buttons only for the steps the lead machine allows
the owner (`advanceLead`); a refusal says which detail is missing. Contacts: name, phone, email, address, each saved as "corrected by
the owner". A phone another record holds is refused ("another record has this number"), never merged. A changed phone or email does
not inherit consent: messages to it wait until consent is recorded again, and drafts to the old address are withdrawn. The audit row
names the fields changed and the actor, never the values. Two people editing: the form carries the row's `updated_at`; a stale
one is refused and shown again.

## 10. Order, roles, proof

| Step | Items | Roles | Depends |
|---|---|---|---|
| 1 | UI-02 | builder + reviewer who reads screenshots (light/dark, 390/1440) | gate |
| 2 | F-02 | three roles (authority) | gate; parallel with 1 |
| 3 | F-03 | three roles (personal data) | 1 |
| 4 | F-04 | three roles (authority, money) | 1 |
| 5 | F-01 | three roles (personal data) | card lane; parallel with 3 and 4 |
| 6 | UI-03 | three roles (authority) | 3, 4, 5 |

Each lane: failing tests first (opus), a different implementer (opus), independent review; own worktree; one schema lane at a time
(F-02 holds 0018; if F-01's new delivery source needs a schema change it takes 0019 after). Acceptance is the plan's "Passes when" column plus: every banned word
test, both themes' contrast, a double submit of every form, a stale form, a source that fails on Home. End state claimed:
implemented and tested in simulation. Bobby's signed-in walk stays his.

## 11. Left to the builder

Markup and class names; file split under the repository's size rules; icons; exact wording inside the rules; tab styling.
