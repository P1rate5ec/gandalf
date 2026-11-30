# Progress report, 2026-11-29 (for Bobby and for the next session)

Everything below is **implemented and tested in simulation** unless it says otherwise. Nothing has run with a real
model, a real call, a real message, a real customer or a deployed database. `main` on GitHub is `094a01c`.

## 1. What the product is today

An AI receptionist for a construction company that also resells products, with the owner's tools around it:

- **The receptionist (brain):** answers calls and website chat; typed tools; reads details back and saves them only after the
  caller confirms; spots emergencies and alerts the owner at once; books site visits; never takes card numbers.
- **Test phone** with local speech, and a **phone-line transport and message senders** that ship switched off.
- **Owner assistant:** spoken or typed; can drive the Mac after one spoken yes per task; sending, spending and deleting ask each time.
- **The 30 automations** Bobby asked for (D-045): all present, each with its own switch, all off; reminders, estimate and
  quote follow-ups, review and referral requests, past-customer outreach, seasonal and announcement campaigns, and the
  receptionist's own call handling. Invoice reminders are an extra (each approved by the owner).
- **Back office:** price book, estimates, invoices, suppliers, job photos. **Resale desk:** stock, buying, offers, product requests.
- **Public website** with chat and booking. **Owner workplace (inspection pages)**, rebuilt this week (below).

## 2. Done in this session (2026-11-25 to 2026-11-29)

| Piece | State |
|---|---|
| Competitor research (receptionists, field-service suites, owner agents), Astryx study, iPhone-or-browser study | Done; `docs/research/2026-11-25-*.md` |
| Fable's plan of features to adopt (F-01 to F-18, UI-01 to UI-06) | **Approved by Bobby** ("approve all", D-100); plan `docs/superpowers/plans/2026-11-25-competitor-gap-and-ui-plan.md` |
| Astryx trial (UI-01) | Passed: our own server-made pages with Astryx's values; React parts only for the Assistant page later |
| iPhone app | Not now (D7): browser first, looked at again after two weeks on his phone |
| Card-number fixes (round 2), independent re-check | Merged; eight remaining findings named (FL-90 to FL-97); D-102 |
| Wave 1 design ("it tells me and I can act") | **Approved by Bobby** ("approve", D-103), with Q1 to Q5 as answered |
| **UI-02 the new look:** six places (Home, Inbox, Schedule, Jobs, Money, Shop) plus Assistant and Settings, phone bottom bar, light and dark, owner's words, dates like "Today, 11:47" | Built, two review rounds, **merged to `main`** |
| **F-02 the clock:** `pnpm clock` runs follow-ups every minute; pages say when it last ran and whether sending is on, off or not known; never claims "nothing is sent" unless that was recorded | Built by test author, implementer, security reviewer; one fix round; **merged to `main`** |
| F-04 approvals queue and form protection | **Paused part way** on `lane/w1-f04` (`wip:`), tests written, partly built, not reviewed |
| F-01 note after each call (and optional text to the owner) | **Paused part way** on `lane/w1-f01` (`wip:`), tests written, partly built, not reviewed |
| Plans for F-03a (edit tasks and leads) | Written, not started |
| Digit withholding design (D9 / D-101): numbers held by code, not seen by the model | Designed (about 6,000 lines of work); waiting for D10 |

### The check

The recorded full check has **not passed** since `bb9afd1` (2026-11-23). Three runs on 2026-11-25 failed only on the
30 minute limit of the main job while other projects loaded the Mac. Secrets scan, package audit and PostgreSQL
(153 of 153) passed. Whole-suite runs without the limit found only timing failures, and every failed file passed alone.
`main` was merged on Bobby's word without a recorded pass.

## 3. Waiting for Bobby

He wrote "yes sync up and keep going" on 2026-11-29; it is not read as "yes to all", so these stay open:

1. **D10** digits: A, a small lane now (complete phone not mixed with other digits; inbound texts screened for card numbers,
   FL-98) and the full design before any live call (recommended); or B, the full design now.
2. **D11** the check's 30 minute limit: A, raise it to 90 (recommended); or B, wait for a quiet Mac.
3. **Q-65** closed urgent items stay closed (recommended yes); **Q-66** lift an unreadable STOP by hand (yes); **Q-67** keep the old
   "Estimate sent today" button until real estimates are used.
4. Before any first real message: Q-63 (old queued messages never sent), Q-64 (call-note texts), the messaging account, consent wording.
5. The approvals button words: "Approve" with "Sending: on. This may go out." instead of the design's "Approve and send".

## 4. New standing instructions (2026-11-29)

- "From now you can keep pushing and merging to my github": push lanes and merge into `main` as work passes review,
  after a gitleaks scan. Still never: force push, deploy, real call or message, paid account, credentials made by an agent.
- Keep the local repository in step with GitHub, and keep the wiki folder `~/Documents/wiki/git/gandalf/` (`README.md`, `branches.md`,
  `log.md`) up to date after every push or merge, then run the wiki sync.
- The wiki also holds a mirror of this repository, `git/gandalf/gandalf.git` (remote `wiki`): push to it after every GitHub push.

## 5. Next, in order

1. Bobby's answers (section 3).
2. A recorded check on `main` (after D11).
3. Finish F-04 and F-01 (new implementers on the paused branches, then security review), then F-03a, UI-03 Home, F-03b contacts.
4. D10's lane. 5. Test drive boot and Bobby's real testing. 6. Wave 2 after his real-model test drive.

## Evening, 2026-11-29

All in simulation (PGlite, fakes, a throwaway local PostgreSQL 17 for `tests/postgres`, D-108); nothing real sent, called or deployed.
The whole state, with commits: `docs/sessions/RESUME-PROMPT.md`, "Where things stand (2026-11-29 evening)".

**Done today**
- Bobby's answers via the CTO, recorded as D-108 to D-114 (D10 option A, D11 option A, Q-65 yes, Q-66 yes in its own lane, Q-67 later,
  push and merge only on the CTO's word, F-01's S-8 page only, the team guard). The Q-65 to Q-67 rows in `open_questions.md` still say "open".
- D11: the gate job's limit is 90 minutes (`ci.yml`), test first; on `k1/kernel` (`920bca6` on GitHub).
- F-04, the approvals queue and the Origin check: finished, fresh Opus review (merge after fixes), fix round 1 done. Tested in
  simulation: 19 files, 431 passed at `238b982`; `pnpm test:pg` 33 files, 166 passed.
- F-01, the call note: finished, fresh Opus review (merge after fixes; S-1 blocker fixed), fix round 1 done. Tested in simulation:
  8 files, 343 passed at `870e6f9`; `pnpm test:pg` 35 files, 159 passed.
- `lane/w1-int2` = `k1/kernel` + F-04 + F-01: ready to push, not pushed (waits for the CTO's check, D-112).
- The test-day guide has a part "What is new to try (2026-11-29)" (`docs/runbooks/test_day.md`).
- The automation registry audit: 22 entries marked "not built" are built or partly built in simulation (`95da63f`, `lane/w1-reg`).

**Waiting for Bobby**
- Deploys, real calls or messages, paid accounts: none asked for; each needs his word.
- The CRM login: he makes it with `pnpm admin:set-login` (agents never do); the model key: he pastes it into `pnpm testdrive` in his own terminal.
- Messaging and phone accounts, a number, a public address (`docs/runbooks/carrier.md`), and Q-63, Q-64 before any first real send.
- The team guard still refuses the lead's shell writes under `var/`, so new lane worktrees there cannot be made, and a reviewer's scratch
  worktree could not be removed (needs-bobby sent, 20:50).
- The shared PostgreSQL that hung on 2026-11-25 was not looked at in this run; the proofs used the throwaway server (D-108).
- A recorded gate (`pnpm ci:local --record`): none since `bb9afd1` (2026-11-23).

**Next**
1. The CTO's check, then push and merge `lane/w1-int2` (with `ab0fd10`, F-04's updated limits, merged in first).
2. D10-A's fix round 1 (D-1 blocker), then its re-review.
3. F-03a (tests being written), the registry correction (`lane/w1-reg`, tests being written), Q-66's lane.
4. A recorded gate on the new `main`. Then Bobby's test drive with the new guide part.
