# What we are missing: synthesis of the research of 2026-11-21

Bobby asked on 2026-11-21 for research agents "to see what we might be missing", after restating
two requirements: the voice agent must "talk like real" and do everything discussed, and the
owner gets a voice agent that can "control the computer/vps/vm and do everything that an ai is
capable of doing for a business".

Four reports were written the same day, each by one agent with web search (generic terms only):

| Report | File |
|---|---|
| A voice that sounds real | `2026-11-21-voice-that-sounds-real.md` |
| The owner's operator agent | `2026-11-21-owner-operator-agent.md` |
| The all-round capability map | `2026-11-21-all-round-capability-map.md` |
| The products on the market | `2026-11-21-market-products.md` |

**How far to trust them.** Nothing was measured by us. No product was called. Much of the
evidence is vendor material or was seen only as search summaries; each report tags its sources.
Treat every number as a lead to re-check before it is quoted or built on. This file is the
coordinator's reading of the four; where it proposes changing something Bobby decided, it says
so and changes nothing.

## The ten gaps that matter most

Ordered by effect on a caller or on the owner. "Now" means buildable and provable on this
computer with no account.

| # | Gap | What to build | When |
|---|---|---|---|
| 1 | **The receptionist has never spoken.** Text acceptance does not predict voice: one benchmark found voice agents completing 31 to 51% of grounded tasks against 85% in text. | The first real-model run, then a voice bake-off scored at the caller's ear over a real line, with locally recorded Caribbean-accented callers as a pass-or-fail set. | Needs a key, then accounts (Bobby) |
| 2 | **Callers are cut off while dictating.** The transport cannot know what the brain just asked. | An `expect` hint on `turn_end` (`open`, `yes_no`, `digits`, `spelled`, `address`, `name`), set by code; the transport tunes listening per hint. | Now (hint, simulator tests) |
| 3 | **A backchannel voids a read-back; tool turns are silent.** | `interruptible` and `kind` on `say`; a ruling that an early "yes" never commits a partly heard read-back; a code-owned acknowledgement line on tool turns. | Now (flags, fixtures, line) |
| 4 | **Code-spoken text is written, not spoken, and sounds like a phone menu.** | A speech-rendering layer for money, times, dates, numbers; fixed lines rewritten in a receptionist's register with approved variants; keypad wording only after an unclear answer; a persona and `voice` section in configuration. | Now (wording is Bobby's to approve) |
| 5 | **The owner hears nothing.** No alert, no per-call summary; the market treats both as standard and one field test lost two emergencies to an unread dashboard. | One text per call to the owner; urgent ones chased until acknowledged, then a second contact. Moves from phase 3 to K2. | Logic now; sending needs a messaging account |
| 6 | **The text channel is probably not SMS.** Two-way SMS is not offered in Jamaica or Trinidad and Tobago by the largest vendor; "WhatsApp" appears nowhere in the repository. The engine's opt-out, consent and cadence rules were written for North American SMS. | A channel-neutral messaging port; the engine's rules re-read against a 24-hour service window and templates; do not start carrier registration before the client's country is known. | Port and rules now; the country is the client's answer |
| 7 | **Booking that only drafts reads as an answering machine.** | At least one appointment type that really books at go-live, with a one-way push to the calendar the business uses. Wave 3 now builds types and `act` (ruled today). | Wave 3 now; calendar needs Q-15 |
| 8 | **No onboarding, no practice calls, no correction loop.** The market goes live in under a day. | An interview that fills `config/business/` as unconfirmed proposals; ten practice calls through the existing harness with a one-page result; each "I don't know" harvested into a weekly list of proposed facts. | Now |
| 9 | **The owner's agent has no body.** The specification is a tool server and a terminal console. Missing: something that converses, voice in and out, approvals on a phone, long tasks, a place to use a browser or a server. | See "The owner's agent" below. | Slices 1 to 7 now |
| 10 | **The 30 functions miss where a contractor loses money.** Nothing drafts an estimate, records a change order, takes a deposit, asks a supplier for a price or tells the owner who owes what. | Estimate drafting from the owner's voice and a price book; a job photo log and change orders accepted by link; a supplier desk; connectors to the accounting system and a payment gateway instead of building either. | After the owner desk; needs the client's answers |

Smaller, all buildable now: a quiet path for spam and wrong numbers (L-18); a language hand-off
enforced by code (L-16); the transfer that fails gracefully back to the agent; emails and exact
addresses taken by text, not by voice; latency bars defined at the caller's ear by turn type.

## The owner's agent

The research recommends, and this synthesis adopts as the working design (FOR BOBBY TO CHECK,
because he suggested plugging Hermes Agent in):

- **Authority stays in our tool server.** Hermes Agent's own security policy says the only
  boundary against an adversarial model is the operating system; its approval gate has no notion
  of "send to a customer" or "change a price"; it moves at more than a release a week. It is not
  a place to put authority.
- **An owner desk of our own**: a small model loop behind a port, whose only tools are the owner
  tool server and an action gateway of typed, draft-first connectors. No shell, no web.
- **A workbench for the computer**: a throwaway virtual machine per job for browser, desktop and
  shell work, holding no secret, with default-deny egress through a proxy on the host, recorded,
  budgeted and reset after each job. This is where "control the computer/vps/vm" lives. Hermes
  Agent (pinned, wrapped whole) and an agent SDK with computer-use tools are bake-off candidates
  for the seat inside it; that bake-off closes Q-44.
- **Voice is conversation, never identity and never approval.** Push-to-talk notes in a signed-in
  home-screen app first; live speech later on the K2 transport. Approvals happen on a page
  rendered by code with a passkey tap, bound to the exact act.
- **Routing rule:** a connector first, the browser second, raw computer use last (browser agents
  succeed on roughly 40 to 60% of live-site tasks under human judging and cost far more).
- **Server administration** as typed runbooks, with one shown-in-full command as break-glass.

## Where our caution could make us worse than the market

A long opening, long read-backs, deferred answers, no spoken price ranges, approval delay. The
remedies are in the market report; the rule that facts, read-backs and outcomes are spoken by
code does not change, but its wording and length do.

## Where we can be clearly better

Nobody on the market sells: never telling a caller something untrue; details right the first
time by server-verified read-back; no lead lost in an outage; negotiation inside the owner's
policy; handling a builder's whole phone (suppliers, subcontractors, inspectors); a full record
with the owner approving what matters. These already exist in simulation or in the design. The
commodity half (answering, text-back, quote follow-up, review requests) sells for a reported
US$29 to US$99 a month inside field-service suites, so it has to be matched, not sold.

## Proposed changes to things Bobby decided (nothing here is acted on)

1. **Functions cut or merged.** The capability map proposes cutting 23, 11 (for construction),
   25, web chat and the booking page, and merging others so that 30 switches become about
   twelve. D-045 item 5 forbids dropping, merging or re-scoping a function without Bobby's
   word. Default: all 30 stay as they are.
2. **Negotiation in text before voice.** This would reverse D-017's order. Default: D-017 stands.
3. **The owner's alert moves from phase 3 to K2.** Default: yes (the council already said the
   emergency alert must not wait for the owner agent).
4. **Estimates, change orders, the supplier desk and the money view come before phases 4b and
   4c.** Default: yes, as new numbered functions 31 onward, specified before they are built.
5. **Hermes Agent is not the owner's agent; it is a candidate inside the workbench.** Default:
   yes, decided by the bake-off.
6. **Invoice reminders approved once per invoice, not per send.** Default: no change until the
   security review of the follow-up engine reads it.

## What only the client or Bobby can answer, and what it decides

Where the business is and how its customers reach it (the channel, the gateway, the accents in
the test set); what it uses for accounts, calendar and mail (the connectors); whether a price
book exists (estimates); which appointment types exist and which may really book; who gets the
alert and who is second; the register and name of the voice; the counsel questions on disclosure
and recording. The four reports list forty questions between them; they are merged into
`docs/decisions/open_questions.md` in a separate pass.

## The order this adds to the council's (D-050)

Nothing below needs an account. Each is a lane with tests first and an independent review.

1. Wave 3 in full (running).
2. The voice seam's contract for sounding real: the `expect` hint, the `say` flags and barge-in
   ruling, the tool-turn acknowledgement, the speech-rendering layer, the lines rewritten.
3. The claim-time planner of the follow-up engine behind a channel-neutral port, with the owner
   alert as its first function.
4. The owner side: specification tasks 2 to 9, then the approvals page, the owner desk with a
   scripted model, jobs, the action gateway with fake adapters, the workbench's walls with a
   scripted hostile agent.
5. Onboarding: the interview, practice calls, the harvest of unanswered questions.
6. The specification of functions 31 onward (estimates, change orders, supplier desk, money
   view, briefing and debrief), for Bobby's approval before any is built.
