# Improvement plan — Nick AI OS

Dated 2026-11-14. Research and review only. No application code was changed for this document.
Head reviewed: `main` at `35252fc` (wave 2 through task 13b, commit `df69d1f`, plus the session-log commit).
Repository: `DreadpiratePickles/gandalf`. Product name in the tree: Nick AI OS.

This plan builds on research already in the repo (`docs/research/`, dated 2026-11-12 and 2026-11-13) and on primary pages fetched 2026-11-14. It does not reopen decisions Bobby already made (D-014 through D-021 in `knowledge/decisions.md`).

---

## 1. What this project is

Nick AI OS is the start of an AI operating system for one construction company that also buys and resells products. The heart is a customer-facing phone receptionist. Around it, later, sit an owner-only assistant, a CRM, follow-up, and a small website (`CONTEXT.md` phases 0–4; kernel roadmap in `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` section 6).

What exists today is the receptionist **brain**: text in, typed tools, text out. A caller’s words arrive as text. A language-model loop may call a fixed public tool registry. Domain code decides prices, slots, and whether anything commits. The server speaks quotes, read-backs, and outcomes itself. A database (PostgreSQL, or PGlite in process) holds the CRM, the transcript, and an append-only audit trail. A read-only inspection site and a fixture simulator sit beside the brain.

What does not exist: telephony, speech recognition, speech synthesis, a voice-transport adapter, an owner endpoint, a website, a deploy, a backup, monitoring, or a scheduled retention job. The Anthropic adapter, `pnpm chat`, `pnpm eval:live`, and `pnpm brain` have never been run against a real model in this repository. `pnpm test:pg` has never run against a real PostgreSQL server. Nothing is in staging or production (`README.md` status table; `docs/limitations.md`).

The governing idea, approved 2026-11-13 (D-014, D-015), is an **LLM-first kernel**: the model leads the conversation; code keeps the facts, the authority, and the record. The product grows by adding tools and owner settings, not by adding more wording filters.

Client business facts are intentionally empty (`config/business/business.yaml`). An unknown fact is spoken as unknown, and someone is meant to follow up.

## 2. Honest current state

### Where the build actually is

`docs/limitations.md`, `docs/architecture.md`, and the header of the kernel design still describe an earlier moment (phase 1a not accepted; wave 1 of `k1/kernel` not merged). That is no longer true of the code.

On `main` today:

| Layer | State |
|---|---|
| Implemented | Brain session, 18 public tools with harm tiers 0–4, reply-check protocol, services, six SQL migrations, brain HTTP API, inspection UI, CLIs, simulator, Anthropic adapter with prompt caching |
| Tested in simulation | Last recorded gate, at `df69d1f`: `pnpm check` exit 0, 3,490 tests in 226 files; `pnpm sim:all` 65 fixtures passed. PGlite and a scripted model only |
| Working in staging | Nothing |
| Verified in production | Nothing |

Wave 1 (uncontested fixes: negotiation-policy floor, retention purge, call caps, runtime-role grants) is in the tree. Wave 2 (tiers, server-spoken outcomes, reply check, keypad on the heard read-back, single-transaction commit, “nothing left hanging”, emergency screening before the database) is implemented. Task 13b is gate-green and **one security re-review short of closed**. The wave itself is not closed: no fresh-clone gate, no whole-wave review, no docs pass (`docs/sessions/2026-11-13-k1-build-continued.md`, end of file). Waves 3–6 are not started. There are no GitHub issues and no pull requests; the work lives in commits and session logs.

Public tools and their tiers (`src/tools/public/*.ts`):

| Tier | Tools | Meaning in the design |
|---|---|---|
| 0 Read | `get_business_info`, `find_appointment_slots`, `search_products`, `get_product_quote`, `end_call` | No commit |
| 1 Capture | `create_lead`, `request_callback`, `request_confirmation_message`, `transfer_to_human`, `report_urgent_situation` | Passed to the owner |
| 2 Confirmed on this call | `save_caller_details`, `book_appointment`, `request_product_hold` | Read-back plus agreement. Hold is still tier 2; wave 3 moves it to tier 1 |
| 3 Change an existing record | `cancel_appointment`, `reschedule_appointment`, `get_my_appointments` | Still callable by the receptionist. Wave 3 makes them owner tasks |
| 4 Money | `evaluate_offer` | Proposal for the owner. Negotiation stays off until an approved policy (D-006, D-017) |

`confirm_action` is gone. Agreement is established by a narrow reply check plus a 63-word allow-list, or by keypad 1, and only after the transport reports the read-back was heard.

### Stack (versions resolved in `pnpm-lock.yaml`, checked against npm on 2026-11-14)

| Piece | Choice | Resolved | Latest stable found |
|---|---|---|---|
| Runtime | Node `>=26` (`.nvmrc` is `26`) | documented 26.13.0 in the README | current line; Temporal is built in (errata E-01) |
| Language | TypeScript strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) | 7.0.2 | 7.0.2 stable. 7.1 is still `-dev` / `-beta` |
| HTTP | Fastify | 5.12.8 | 5.12.8 |
| Validation | Zod | 4.6.7 | 4.6.7 |
| ORM | Drizzle | 0.45.4 | 0.45.4 |
| Database | `pg` 8.23.1; PGlite 0.5.16 for local and tests | same | same |
| Model SDK | `@anthropic-ai/sdk` | 1.8.0 (published 2026-11-10) | 1.8.0 |
| Logging | pino | 10.4.0 | 10.4.0 |
| Tests | Vitest | 5.1.0 (2026-11-02) | 5.1.0 |
| Lint | Biome | 2.6.7 | 2.6.7 |
| Package manager | pnpm | 10.33.4 | pinned in `packageManager` |

Dependencies are not the problem. They are current. The Anthropic adapter already sets ephemeral `cache_control` on the system prompt and the last tool definition (`src/adapters/llm/anthropic.ts`).

About 203 TypeScript files under `src/` (~27,000 lines) and 264 test files. The largest source files exceed the project’s own ~400-line review limit: `src/services/inspection.ts` (648), `src/services/contacts.ts` (500), `src/db/schema.ts` and `src/services/calls.ts` (422 each), `src/http/brain/live_calls.ts` (398), `src/http/brain/app.ts` (394), `src/domain/safety/spoken_claims_guard.ts` (381, frozen by K-11).

There is no `.github/` directory. `pnpm check` (Biome, `tsc`, import boundaries, Vitest) is the only gate, and nothing runs it on push. `pnpm secrets` (gitleaks) and `pnpm test:pg` are outside that gate. `pnpm audit --prod` was clean when last recorded (2026-11-12); it is not part of the gate either.

### What is strong

- **The shape matches what shipped products actually do.** Trades platforms (ServiceTitan, Housecall Pro, Jobber) let a model talk and let a system of record decide booking, price, and cancellation. Enterprise agent write-ups (Salesforce Agentforce, Sierra, Cresta, OpenAI’s guardrails guide, OWASP LLM06) say the same thing: the model leads; code owns side effects, money, and permission. This repo already does that, and it is stricter than the trades products on read-back and on “no card on the call.” Sources in section 4.
- **Two worlds are enforced, not just described.** Public code cannot import an owner tool. `scripts/check_import_boundaries.ts` fails the build if it tries. `src/tools/owner` and `src/owner` do not exist yet, which is correct for this phase.
- **Fail closed, and do not drop the lead.** Caps, greeting failure, database outage, and end-of-call failure end in a spoken line plus a spool or a task (D-019, D-021). Emergency language is screened before the database is touched (wave 2 task 13b).
- **Money is boring on purpose.** Integer minor units, one pricing module, negotiation off until an owner-approved policy version, and a policy that can push a price under the floor is refused at activation.
- **The tests test the server, not a mock of the server.** Fixtures run the real session, tools, and an in-memory Postgres. The model is the only scripted part, and the README says so.
- **Review culture is real.** Implementers do not verify their own tasks. Session logs record failed reviews and the rulings that followed. That is rare, and it is why the protocol is as tight as it is.
- **Honesty is a feature.** The README separates “implemented,” “simulated,” “staging,” and “production,” and refuses to promote a claim without a command. The status docs have since fallen behind the code; the habit is still the right one.

### What is weak, risky, or unfinished

**The product has never spoken to a caller or to a real model.** Every latency number in the simulator excludes speech and excludes the model. The design’s own anti-goal is “a product that still has not taken a real call when the first two phases are done.” More wording filters will not move that.

**The status documents are behind the code.** A reader of `docs/limitations.md` will believe wave 1 is unmerged and that phase 1a failed verification. `docs/architecture.md` still says “Node 22+” (line 46) while `package.json` requires Node 26. The kernel design header still says “draft for Bobby’s approval” (line 3) after D-015 approved it. `.env.example` still documents `ADMIN_PASSWORD` (lines 9–10), which the server no longer reads. This is how a careful project starts making false claims about itself.

**Security findings that are still open in the code:**

| ID | What is still true | Where |
|---|---|---|
| O-1 High | A card number split across three or more inputs, or given one digit at a time, still reaches the model and the stored transcript. Wave 4 (K-10) is the planned disposition, including an accepted residue for a split that never mentions a card | `docs/limitations.md` line 240; design section 5.6 |
| O-2 Medium | A spoofed caller ID can still attach to a contact and, on the current tools, cancel, reschedule, or list appointments. Task 13 stopped an unconfirmed number from overwriting a confirmed one. Wave 3 (K-08) is what makes caller ID a hint | `docs/threat_model.md` T-05 |
| O-4, O-5 Medium | The spoken-claims guard misses shorthand (“4.5k”) and some sentences with no price word. K-11 froze the guard. Widening it is an anti-goal of the approved design | `docs/limitations.md` lines 243–244 |
| O-6 residual | Age purge, per-number and per-day call caps, and a grant command exist. PostgreSQL enforcement of the grants has never been executed. The runtime role keeps `UPDATE` on `negotiation_policies`, so a compromised process can activate a policy and only the use-time gate remains | `docs/database_roles.md`; `docs/limitations.md` lines 95–97 |
| R2-L2 Low | Admin scrypt has a per-address limit and no global cap on concurrent checks | `src/http/admin/auth.ts` |
| R2-L3 Low | Migration 0003 backfills every existing number as “stated,” which orphans pre-migration appointments on a real import. No production data exists, so this bites at first import | `src/db/migrations/0003_identity_binding_and_read_back_spoken.sql` |
| R2-L6 Low | The login file is checked for mode `0600` only: no uid, no parent-directory check, no no-follow | `src/http/admin/login_store.ts` |
| T-07 | The exclusion constraint is the double-booking control. The two-connection proof has never run | `tests/postgres/booking_race.pgtest.ts` |
| T-09 | gitleaks is `pnpm secrets` and is not in `pnpm check`. A historical fake key in git history was the original finding | `docs/threat_model.md` T-09 |
| T-10 residual | No token budget, no spend alarm, no provider-side limit. Caps are soft if many calls start together. Per-call limits are 80 turns, 15 minutes, 120 model requests, 200 tool calls | `src/config/business.ts`, `src/services/spend_caps.ts` |

**Operational holes that will matter on the first real call:**

- Live sessions live in one process’s memory (`src/http/brain/live_calls.ts`). A restart drops the conversation. `/end` can still close the row.
- The spool rewrite can race a second process appending (`src/adapters/spool/file_spool.ts`). The session log says this must be closed before any live call.
- A database error that is not an outage, on a turn after the greeting, can still end as HTTP 500 with the session left live and no spoken fallback (`docs/limitations.md` lines 173–183). Task 13b fixed unscreened input and end-of-call spooling. It did not claim to close this mid-turn case. Re-read it against the code before calling it fixed; the limitations file predates the merge.
- Retention runs only when a person runs `pnpm retention:purge`. Periods are placeholders (90 days of transcripts, 730 days of records) until Q-19.
- Nothing checks that `SPOOL_DIR` is the directory the brain writes.
- There is no deploy, backup, health alert, or log shipping. The inspection UI binds to localhost and has never had its current login exercised in a browser (invariant 12: only Bobby creates that login).
- `pnpm test:pg` exits 3 until Bobby supplies a PostgreSQL 15+ superuser URL. The privilege story and the booking race are reasoned, not observed.

**Tech debt that is real but secondary:**

- Several service files are past the review-size limit (listed above).
- The suite boots a database per file. Errata E-07 recorded about 127 seconds under heavy load; later gates were longer as the test count grew from ~1,500 to 3,490. A template database was added. It is still a long gate to run by hand, which is another reason it belongs in CI.
- Work is tracked in session logs rather than issues. That made the build fast and makes the next session dependent on reading hundreds of lines before it knows what is unfinished.
- `.env.example` lags `src/config/env.ts` (also missing `BRAIN_HOST`, `BRAIN_PORT`, `ADMIN_LOGIN_FILE`, `DATABASE_MIGRATE`).

## 3. How this compares with practice in November 2026

The useful comparison is not “which framework is newest.” It is whether the architecture can say a price exactly, book only what the owner allowed, and survive a noisy phone. On that test the design is already aligned with the evidence. The gap is that the evidence has been collected and the phone path has not been built.

### Voice architecture

LiveKit’s current docs distinguish three pipelines ([pipeline types](https://docs.livekit.io/agents/models/pipelines/), [realtime overview](https://docs.livekit.io/agents/models/realtime/)):

- **STT → LLM → TTS.** Modular, auditable, and `say()` speaks the exact string. This is the production default Sierra’s engineers have described, and it is ADR 0001’s primary candidate.
- **Turn-based realtime (OpenAI Realtime, Gemini Live) with a separate TTS** (“half-cascade”). The model hears tone; your TTS speaks the words. LiveKit documents this as the way to keep realtime understanding and exact speech.
- **Full-duplex (OpenAI GPT-Live).** The model decides its own turns. LiveKit’s GPT-Live page says it has no text-only modality, so it cannot be paired with your TTS, and it cannot be made to speak a script. `session.say()` needs a TTS the model can talk over. Transcripts arrive after the audio. ([OpenAI GPT-Live on LiveKit](https://docs.livekit.io/agents/models/realtime/gpt-live/); [OpenAI live prompting](https://developers.openai.com/api/docs/guides/live-prompting) says the model may paraphrase a greeting.)

The only blind agent arena found in the repo’s 2026-11-13 research (Artificial Analysis, 2026-08-24) ranked a speech-to-speech model first on preference and near last on tool success, with a cascade close on preference and better on tools ([article](https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena)). Preference tracked time-to-first-audio. That is why ADR 0001’s addendum says to measure delay before chasing a voice, and to keep Decision 1 (the brain speaks text).

**Recommendation stands: do not make GPT-Live the speaker.** Use it, if at all, as a listening reference in the bake-off. Ship a cascade or a half-cascade so prices, read-backs, and the emergency script stay exact. The pass bar in the ADR (p95 under 1.5 s, barge-in stop under 0.5 s) should be checked against a median nearer 0.8 s, which the 2026-11-13 voice note already proposed. LiveKit’s current turn-detector defaults are 0.5–3.0 s of endpointing, or 0.3–2.5 s with the audio turn detector, and adaptive interruption with false-interruption resume ([turn detector](https://docs.livekit.io/agents/logic/turns/turn-detector/), [tuning](https://docs.livekit.io/agents/logic/turns/tuning/)). Digit strings and addresses are where agents cut callers off; those belong in the bake-off script, which ADR 0001 already lists.

**TTS shortlist, unchanged from the 2026-11-13 note, to be re-read on test day:** ElevenLabs v4 Turbo first on the Artificial Analysis blind board (read 2026-11-13), then Cartesia Sonic, Inworld, Rime, and one Google voice. The board moves monthly. No public board scores 8 kHz phone audio. Normalise numbers to words on the server before synthesis. ElevenLabs’ own agent guide says the model reads digits and “@” badly ([prompting guide](https://elevenlabs.io/docs/eleven-agents/best-practices/prompting-guide.md)).

**Framework:** LiveKit Agents for Node is still the best fit. Same language as the brain, `say()` for server lines, SIP, DTMF, and a turn detector that is now built into `@livekit/agents` rather than a separate plugin. Pipecat remains the Python alternative and would split the runtime. Twilio ConversationRelay stays the small-adapter comparator from ADR 0001. Managed platforms (Vapi, Retell, ElevenLabs Agents) are a reasonable exit if operating a media server becomes the bottleneck; they are a poor place to put the business rules, which is why they were rejected as the primary home (D-004).

### Models

Anthropic’s price page, fetched 2026-11-14 ([pricing](https://platform.claude.com/docs/en/about-claude/pricing), [models](https://platform.claude.com/docs/en/models/overview)):

| Model | ID | Input / output per million tokens | Role it fits |
|---|---|---|---|
| Haiku 5.5 | `claude-haiku-5-5` | $0.10 / $0.50 up to 100k prompt tokens, then $0.50 / $2.50 | Reply judge, classifiers. One short prompt, one of four verdicts |
| Sonnet 5.5 | `claude-sonnet-5-5` | $2 / $10. Cache read $0.10 | Default dialogue model. Fast enough for a phone turn, tool use is the product |
| Opus 5.5 | `claude-opus-5-5` | $4 / $20. Cache read $0.20 | Hard turns only, if the eval shows Sonnet failing them |
| Fable 5.2 | `claude-fable-5-2` | $8 / $40 | Not a receptionist model. Cost and latency are the wrong shape |

The repo does not choose a model (`LLM_MODEL` is empty on purpose). That is right. Choose by the wave 5 eval, not by a leaderboard. Cache the stable prefix (already implemented). Keep the reply judge a separate, smaller call with no tools (already the port in `src/adapters/reply_judge/port.ts`). A frontier model on every turn is how a 15-minute cap still produces a surprising bill; Haiku-class for the judge and Sonnet-class for dialogue is the 2026 cost shape. Add a provider-side monthly cap and an alarm the first week a key exists. The code caps calls and requests. It does not cap tokens (threat T-10).

Prompt caching is the single cheapest latency and cost win already in the code. Use it on the system prompt, tool definitions, and business facts. Do not cache the caller’s words.

### What the trades products do that this repo does not

From the 2026-11-13 landscape report, which is still the right reading:

- They book into a real calendar the owner already uses. This repo’s calendar is internal until Q-15 is answered. That is fine for the first calls. It is not fine as the long-term system of record if the owner lives in Google Calendar or a paper book.
- They make their money on **follow-up**: missed-call text-back, estimate chasing, reminders. Avoca, Netic, Broccoli, Hatch, and Podium are sold on that, not on inbound grammar ([landscape report](docs/research/reports/AI%20receptionist%20competitor%20landscape%202026.md)). Phase 4 of the kernel roadmap is the right place. It should not wait until the owner agent can drive a desktop.
- None of them negotiate price. D-017 says this receptionist will, inside an owner-approved policy, with the owner confirming the agreement. That is a real differentiator for the resale side and a real liability if it ships before the policy and the eval exist. Keep it off until both exist.
- Identity is weak everywhere. Caller ID is not proof. STIR/SHAKEN attests the signing provider, and it falls off TDM legs ([CRTC 2021-267](https://crtc.gc.ca/eng/archive/2021/2021-267.htm) is the Canadian requirement; the landscape note records the TDM caveat). Wave 3’s “caller ID is a hint” is the correct product decision. Step-up (a code to the number on file) belongs with the first self-service change, not before the first message-taking call.
- Card capture on the call is a PCI problem. Twilio’s payment resource keeps tones away from the agent ([Twilio Payment](https://www.twilio.com/docs/voice/api/payment-resource)). This design correctly refuses to take a card. Wave 4 still has to stop a volunteered number from landing in the transcript and the prompt. OWASP’s excessive-agency note is the matching control: approval in front of the high-impact tool, and the downstream system enforces it again ([OWASP LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)).

### Owner assistant

D-016 asks for a Hermes-style owner agent that can use the computer. Hermes Agent (Nous Research) now drives a desktop in the background through `cua-driver`, with an approval gate on clicks and typing, and a refusal when nobody is present to approve ([computer use](https://hermes-agent.nousresearch.com/docs/user-guide/features/computer-use)). That is a real product. It is also the wrong first owner surface.

The 2026 failure mode for “owner agent reads the CRM” is stored prompt injection: a caller’s lead note becomes an instruction when the owner’s agent reviews it (ForcedLeak against Salesforce Agentforce; the same class of bug in personal agents). The landscape report records these. Hermes’ own prompt tells the model not to follow instructions in screenshots. That is a prompt, not a boundary.

The cutting-edge pattern that fits this business is narrower:

1. An authenticated channel (signed-in app, or the owner’s own Claude/ChatGPT via MCP — Jobber shipped MCP connectors in September 2026).
2. The owner tool registry only. No shell, no arbitrary URL, no computer use, until the registry has been boring for a while.
3. Read, then draft-for-approval, then act-within-limits. Sends, spends, deletes, and price changes stay on the approval inbox (already the kernel rule).
4. Caller text wrapped as data, never as instructions (threat T-17).

Evaluate Hermes as a **runtime behind that registry**, on a machine that is not the production database host, after the receptionist is taking real calls. Do not let it be the thing that delays K2.

### Testing and delivery

Parloa’s published gate is the closest match to this repo’s culture: a scenario catalogue, deterministic checks for hard invariants, a model judge for the rest, and “any hard-invariant miss is critical” ([Parloa](https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/)). Wave 5 (`pnpm eval:live` with a simulated caller) is that gate. It is designed and not built.

What 2026 practice adds, and this repo lacks:

- The gate runs on every push. A 3,490-test suite that only runs when someone remembers is not a gate.
- A real Postgres service runs the two proofs that PGlite cannot prove (booking race, grants).
- Secret scanning is on the pull request, not a manual `pnpm secrets`.
- Voice evals are audio, on the real trunk, with noise, names, and digit strings. Text fixtures stay as the server regression. They are not a substitute. Coval, Hamming, and the LiveKit `simulate` path are the commercial versions of this; the ADR’s ten-call bake-off is enough for one business and does not need a platform subscription to start.
- Traces per turn: caller end-of-speech, model first token, tool time, TTS first byte. The simulator already prints four brain-only distributions. The transport has to add the ones a caller feels. OpenTelemetry export is the boring way to keep them. The domain must not import a vendor SDK to do it (invariant 5); an adapter can.

### Legal posture (not advice)

`docs/research/2026-11-12-compliance.md` is a checklist, explicitly not legal advice, and several primary texts were not fetched. The engineering defaults already match the conservative reading: AI disclosure in the first sentence, recording off, all-party treatment until Q-18 is answered, no outbound, no card. Two items to keep in front of counsel before a real number is forwarded: recording and transcription notice **before** any audio is stored (the wiretap suits in the landscape note are about notice, not about model quality), and the TCPA treatment of any later outbound or marketing text. EU AI Act Article 50 transparency has applied since 2 August 2026; it matters only if callers are in the EU, which is a Q-18 question.

## 4. Open questions and recommended answers

Nothing in `docs/decisions/open_questions.md` is marked `answered`. Rows marked `default` are running on a safe default and still need the client. Rows marked `open` block a behaviour, not only a fact.

Coordinator rulings marked “FOR BOBBY TO CHECK” in `docs/sessions/2026-11-13-k1-build-continued.md` were implemented. They are listed because Bobby has not confirmed them. Reversing the word lists now would be a new wave; confirming them is a one-line decision.

Research notes contain long “not found” tables (`docs/research/reports/` and `docs/research/2026-11-12-compliance.md`). Those are evidence gaps, not product decisions. The ones that change a build choice are folded into the architecture rows below. The rest should be re-checked on the day a vendor is signed, not turned into tickets.

### 4.1 Client facts (Q-01 to Q-33)

Source: `docs/decisions/open_questions.md`. Catalogue additions Q-24 to Q-33 are repeated in `docs/superpowers/specs/2026-11-13-receptionist-capability-catalogue.md` lines 96–113.

| ID | Lines | Question | Recommended direction | Why | Main alternative | Tradeoff |
|---|---|---|---|---|---|---|
| Q-01 | 13 | Legal name, and the name to say | Bobby asks once, in writing. Until then the placeholder stays and staging refuses to start | A wrong name on a recorded call is the first thing a caller hears | Invent a friendly name | Breaks invariant 2. Do not |
| Q-02 | 14 | Services offered and refused | Leave “unknown,” callback. At the client meeting, capture a short yes-list and a short no-list (roofing, structural, mould, anything licensed) | The model will otherwise imply the company does the job | A long services essay in the prompt | The prompt is not the source of truth. Config is |
| Q-03 | 15 | Service area | Capture the address. Never say “we cover that” until cities or a radius are configured | False coverage promises are how the Air Canada chatbot case hurts a small firm | Radius from the shop with a guessed centre | A guessed centre becomes a fact. Wait |
| Q-04 | 16 | Hours, holidays, timezone | **Blocking for booking.** Get the timezone and weekly hours before any `act` appointment type. Holidays can follow | Timezone unset already blocks booking. Guessing UTC-on-the-phone will book the wrong slot | Book in the server’s zone and apologise | The wrong visit time is a lost job |
| Q-05 | 17 | Languages | English only, other languages become a callback task. Add a second language only after the English line is stable | One language, one TTS voice, one turn-detector language setting | Multilingual realtime model on day one | Recognition and disclosure wording both get worse |
| Q-06 | 18 | What is urgent, who is called, when | Keep the generic emergency script (advise local emergency services, no diagnosis). Add one on-call number and hours when the client has them. Do not promise dispatch | The lexicon is a phrase list (L-05). It should over-trigger | Let the model judge danger | The failure mode is a missed gas smell |
| Q-07 | 19 | Estimate: visit or phone, duration, lead time | Default to an estimate-visit request for the owner (`draft`), 60 minutes, lead time “unknown” until he says | Matches every trades product and D-015’s draft-first call | Book a visit as soon as hours exist | He will not have approved the slot rules |
| Q-08 | 20 | Bookable days, slot, buffer, max per day, resource | No self-service booking until he answers. One resource (him) is enough for the first version | A-01 is one owner. A crew calendar is phase 3 | Multiple resources now | Schema can wait. The exclusion constraint is per resource already |
| Q-09 | 21 | List prices, tax, deposits, refunds, who may discount | No construction price is spoken until he gives a range. Product prices come only from the catalogue. Deposits and refunds are “someone will confirm” | Incumbents state configured fees. They do not invent ranges | A wide verbal range (“decks start around…”) he did not approve | A range becomes an offer |
| Q-10 | 22 | Product categories and where stock lives | Empty catalogue. Product questions become leads. First import is a spreadsheet he already keeps, by a command he runs, not a live POS | There is no evidence of a POS | Scrape a website | The site does not exist (phase 4) and would be untrusted input |
| Q-11 | 23 | Delivery, pickup, fees | Do not promise delivery. Capture the request | Same as Q-03 | Assume local pickup | Fine only after he says so. Ask in the same meeting |
| Q-12 | 24 | Transfer target, number, hours | No transfer target until a **second** number exists. Callback or voicemail until then | ADR 0001: forward-all to the AI makes transfer back to the same cell loop | Transfer to the cell that is forwarding | The call forwards again |
| Q-13 | 30 | Carrier and whether conditional forwarding works | Do not touch the real number. When he is ready, test forward-all and whether caller ID survives, on his carrier, with a test call | The ADR already records that caller ID is not guaranteed across forwarding | Port first | Least reversible. Do it after a month of real calls, as the ADR says |
| Q-14 | 31 | Keep the cell and forward, or port | **Forward-all during agreed hours** to a new receptionist number. Port only after a month | Reversible from the handset in seconds | Port on launch day | A bad week cannot be undone from the phone |
| Q-15 | 32 | Calendar in use | Keep the internal calendar for K1 and the first staging calls. Add a Google or Apple adapter only if he actually lives there | The seam is the point of the architecture | Build the Google adapter before the first call | Delays the only milestone that matters |
| Q-16 | 33 | Email, accounting, contact import | None in K1 or K2. Import is phase 3, and migration 0003’s backfill (R2-L3) must be fixed before any real import | A bad backfill orphans appointments | CSV import now | Writes identity before wave 3’s rules exist |
| Q-17 | 34 | How he takes payment | No payment links until he asks. Never a card on the call. When payments come, a hosted link only | PCI and the design agree | DTMF card capture | Puts digits next to the model. Twilio Pay is the only pattern that avoids that, and it is a later project |
| Q-18 | 40 | Jurisdiction | Treat every call as all-party and unknown-location until counsel and the client answer. Get the country and province at the meeting. The compliance note’s union of all-party US states is the safe list | Interstate calls follow the stricter rule in the secondary sources the note cites | One-party because the business is in a one-party province | Callers are not. Recording notice still belongs in the first sentence if recording is ever turned on |
| Q-19 | 41 | May calls be recorded, may transcripts be kept, for how long | **Recording stays off.** Transcripts 90 days, contact records 24 months, as the current placeholders, until counsel says otherwise. Add a floor in config so a typo cannot set retention to one day. Schedule the purge only after the periods are confirmed | Placeholders are already in code. A schedule without an answer is how data is deleted early | Keep everything | T-15 and every privacy statute point the other way |
| Q-20 | 42 | AI disclosure wording | Keep the current first-sentence disclosure. Counsel may tighten it. Do not delay it, and do not make it a paragraph | Upfirst’s (vendor) dataset associated disclosure with fewer hang-ups. The legal default is to disclose anyway | A softer disclosure after rapport | Conflicts with the wiretap-notice cases and with EU AI Act Art. 50 if any caller is in the EU |
| Q-21 | 43 | Consent for confirmation texts | Leave sending disabled. When a provider is approved, transactional only, only if the caller asked, wording stored with the consent row | The outbox already refuses to send | Send a recap after every call | TCPA and CASL. The compliance note could not confirm the exemption line. Counsel first |
| Q-22 | 44 | Outbound AI calls | Not in K2. Phase 4, texts before calls, allowlist, caps, owner approval per kind | The catalogue section 7 already says this. Toll fraud is the one voice-agent loss with a dollar figure in the research | “While we have the model, let it dial” | An open outbound endpoint is how a demo lost ~$1,000 in carrier charges |
| Q-23 | 45 | Privacy contact | His name and a mailbox he reads, recorded in config. Requests become tasks until then, which is the current default | Access and deletion need a human | A shared inbox nobody watches | The deletion command exists; the person does not |
| Q-24 | 61 | Which callers matter, which missed calls hurt | At the meeting, rank three: new job leads, existing customers with a problem, suppliers changing a delivery. Build alerts for those first | The catalogue is a superset. Alerts for all of it will train him to ignore them | Equal urgency for every caller type | The urgent task stops meaning urgent |
| Q-25 | 62 | Starting prices he will say aloud | None until he writes them down. Then configured ranges only, with the “confirmed in writing” line the design already calls for | Same as Q-09 | Let the model hedge (“it depends”) with a number in the sentence | The guard will miss some of those sentences (O-4). Do not give it numbers to miss |
| Q-26 | 63 | Appointment types and which may be booked | Configure types in wave 3, every one `draft` until he sets `act`. Suggested first types: estimate visit, pickup, call with him. He deletes what he does not want | D-015 call 2. Fail closed is already specified | Book automatically once hours exist | He has not set a max-per-day (Q-08) |
| Q-27 | 64 | Product pricing policy, and may a deal close on the call | Negotiation stays off until he approves a policy version. An accepted offer remains a proposal he confirms (D-017). Do not let a deal close on the call in the first version | No incumbent negotiates. The floor-leak finding (O-3) is fixed in code and not proven on real Postgres | Autonomous accept at or above target | One bug publishes the floor, which the threat model calls out as the pricing asset |
| Q-28 | 65 | Suppliers and subcontractors, and what may be said | Take a message. Disclose nothing about jobs, prices, or other customers. A named allowlist can come after he has used the line for a month | The catalogue’s K2 behaviour | Recognise them by caller ID and read the schedule | Caller ID is spoofable (O-2, T-05) |
| Q-29 | 66 | How and when to alert him | Inspection task now. First live alert: SMS to his cell for urgent only, during hours he names, via the outbox, after Q-21’s wording exists. Everything else waits in the inbox | A-04: he will not live in a web page. He will live on his phone | Push every call to SMS | He will mute it |
| Q-30 | 67 | What a caller may hear about an existing job, and how they prove it | Nothing on the call in K2 beyond “I’ll have him call you.” Step-up is a code to the number on file, in the live phase, before any self-service change | Wave 3 already plans tier 3 as an owner task | Knowledge questions (“what’s the job address?”) | Those are public |
| Q-31 | 68 | Does he buy goods callers offer, and within what limits | Take a message. Buying limits are phase 5. Do not negotiate a purchase in K2 | D-017 is about selling. Buying is a different policy | One shared floor for buy and sell | The floor means opposite things |
| Q-32 | 69 | May the agent place calls or send texts for him | No, until phase 4, and then only the kinds he lists, to numbers on an allowlist | Q-22 | Texts yes, calls no, starting in K2 | Missed-call text-back is the one exception worth making as soon as the carrier and the consent wording exist. It is inbound-triggered, not a campaign |
| Q-33 | 70 | Which documents may be sent | None in K2. Insurance certificate is the one to ask about first, and only as a file he has approved, sent by the outbox | A model must not draft an insurance claim | Email whatever is in the CRM | There is no document store, and caller text would ride along |

### 4.2 Assumptions that are still load-bearing

Source: `docs/decisions/open_questions.md` lines 47–54.

| ID | Assumption | Recommendation | Why | Alternative | Tradeoff |
|---|---|---|---|---|---|
| A-01 | Tens of calls a day, a few at once | Keep the modular monolith. Revisit if concurrency stays above about five | Splitting services now adds an operator he does not have | Microservices or a managed agent platform | Operating cost, and the rules move toward the vendor |
| A-02 | One business, one tenant | Keep one deployment per business (D-015 call 1) | A second client is a second database. Row-level tenancy is a different security project | Multi-tenant SaaS from the start | Every query, the inspection login, and the spool become shared-fate |
| A-03 | Noisy mobile callers | Bake-off on a real mobile, with job-site noise, as the ADR says | Wideband leaderboards do not measure this | Studio recordings | They will pick the wrong voice and the wrong endpointing |
| A-04 | Owner is not technical; voice plus a simple page | Ship the inspection UI as the inbox, plus one SMS for urgent. Do not start with computer-use | He will not administer Hermes | A full owner voice agent first | Delays the receptionist, which is the product |
| A-05 | Staging uses a new number, never his real one, until launch is approved | Keep. It is already a gate | Reversibility | Cut over his cell on day one | Q-14’s failure mode |

### 4.3 Architecture and vendor choices still open

| Item | Where | Recommendation | Why | Alternative | Tradeoff |
|---|---|---|---|---|---|
| Voice vendor | `docs/decisions/0001-voice-stack.md` lines 3–4 and 50–63. Decision 2 is “recommended, awaiting approval” | Approve the bake-off, not a vendor. Primary: LiveKit Agents (Node) cascade on the framework’s cloud for staging. Comparator: Twilio ConversationRelay. Reference only: speech-to-speech, and not GPT-Live as the speaker | Exact speech is a requirement (prices, read-backs, emergency script). LiveKit and OpenAI both say full-duplex cannot speak a script | Start on Retell or Vapi custom-LLM | Faster first call, fewer turn-taking knobs, and a migration later. Acceptable as a time-box if LiveKit hosting stalls, not as the place the rules live |
| Pass bar | ADR lines 78–79; addendum lines 144–149 | Measure p50, p95, p99. Treat p50 near 0.8 s and p95 under 1.5 s as the hypothesis, not the contract, until ten real calls exist | The addendum’s own evidence is that delay beats timbre, and that published thresholds are vendor-chosen | Lock 1.5 s p95 before any audio exists | A number with no measurement becomes a false failure or a false pass |
| TTS voice | ADR addendum lines 134–137; voice report | Blind listening test on the phone path: Eleven v4 Turbo, Cartesia Sonic 3.x, one of Inworld or Rime. Re-read the Artificial Analysis board that morning | The board churned three times in five months of 2026 | Pick ElevenLabs because Bobby named it | He may be right. The test is cheap and keeps him from inheriting a wideband-only winner |
| Dialogue model | `LLM_MODEL` unset; design section 9, line 388 | First eval: `claude-sonnet-5-5` for dialogue, `claude-haiku-5-5` for the reply judge. Change only if the report says so | Sonnet 5.5 is the current speed/cost point ($2/$10). Haiku 5.5 is an order of magnitude cheaper for a four-way verdict. Cache reads make the prefix cheap | Opus or Fable on every turn | The tail of model latency is already the cascade’s weak point. A slower model misses the pass bar |
| Reply-check model vs one model | Design section 5.4 and section 9 | Keep a separate judge with no tools. Same provider is fine | A judge that shares the conversation can be talked into “agreed” | One model that confirms its own proposal | That is the tool that was removed on purpose |
| Owner runtime | D-016; kernel design section 6 as amended | Do not choose Hermes yet. Write the phase-3 design when K2 is live. Hermes is a candidate runtime behind the owner tool registry, on a separate machine, with approvals on send, spend, delete, and price | Computer use on the CRM host is the stored-injection plus shell-access problem | Plug Hermes in as the owner product now | It can click past the registry. The registry is the control |
| Owner channel | D-015 call 9 was “signed-in app”; D-016 amended to voice and text | Signed-in app (or MCP into his own Claude/ChatGPT) first. Voice inside that channel later. Never a phone number plus caller ID | T-16. No shipping small-business product found that authenticates an owner by caller ID | A secret PIN on a second phone number | Works, and is easier to social-engineer than a signed-in session. Keep it as a backup alert channel, not the authority channel |
| Internal calendar vs his calendar | Q-15, architecture | Internal until the first month of calls, then adapt the one he uses | Proves the brain before the integration | Google Calendar in the first slice | OAuth, scopes, and a second source of truth before a single booking has been watched |
| One business per deployment | D-015 call 1, design lines 61–63 and 414–416 | Closed. Do not reopen unless a second client is real | — | — | — |
| Booking starts as `draft` | D-015 call 2, design lines 417–419 | Closed. Wave 3 must implement it. The question left is which types exist (Q-26), not whether the default is `draft` | — | — | — |
| Premature “you’re all set” | D-015 call 5 | Closed: measure in the real-model eval, do not hold every reply | Another wording filter | Blocking all success-words | The design names that as a failure |
| Card-number residue | D-015 call 8; design lines 259–262 | Closed as a design choice: length rule and end-of-call scan in wave 4; a split number that never says “card” may reach the provider before the scan. Security review in wave 6 judges whether O-1 is still High | The rolling window in front of the model was withdrawn on purpose | Build the rolling window anyway | More false redaction of phone numbers and addresses, which the read-back path needs |
| Negotiation timing | D-017 overrules design call 10 | Closed: on in K2 only after a policy is approved, and the agreement is still a proposal. Do not start K2’s negotiation work before the policy and the eval | — | — | — |
| Forward vs port | ADR lines 82–97 | Closed as a recommendation: forward-all to a new number, second line for transfers, port after a month. Still needs the client (Q-13, Q-14) | — | — | — |

### 4.4 Engineering items the build left open

| Item | Where | Recommendation | Why | Alternative | Tradeoff |
|---|---|---|---|---|---|
| Wave 2 is not closed | Session log, final paragraphs. Task 13b re-review never ran | Finish that re-review, then the fresh-clone gate and the docs pass, before wave 3 | The project’s own rule is that a wave is closed by someone who did not write it | Start wave 3 on top | The next design will be reviewed against a tree nobody has accepted |
| Waves 3–6 | Kernel index lines 203–246 | Do them in order. Do not skip to voice (that is K2) and do not skip to the owner agent | Wave 3 is identity. Wave 4 is card data. Both are worse on a live line than in a fixture | A “thin” live call that still has O-1 and O-2 | The first real caller is the one who reads back a card number or a neighbour’s appointment |
| Real PostgreSQL proofs | `docs/limitations.md` lines 77–90; D-020 | Bobby provides `PG_TEST_ADMIN_URL` (superuser, PostgreSQL 15+, no agent creates the role). Run `pnpm test:pg`. Put it in CI | PGlite cannot show the exclusion constraint under two connections, or that grants stick | Keep reasoning about Postgres | The audit trigger and the booking constraint are the two controls that are not in TypeScript |
| Model key and `pnpm eval:live` | Kernel index task 6d, line 244 | After wave 5’s harness exists, one key, one recorded run, bar for premature success set from that run | The scripted fixtures cannot be the baseline. The design says so | Ad-hoc `pnpm chat` as the eval | No score, no regression |
| Which models, personas, rubric wording | Design section 9, lines 387–388 | Sonnet 5.5 and Haiku 5.5 as above. Personas start from the existing 65 fixtures restated as goals, plus the four misbehaving-model cases in section 5.7. Rubric stays the six measures already named | Inventing a new rubric is how evals stop matching the product | A generic “helpfulness” judge | It will praise a confident wrong booking |
| Plain-yes allow-list (63 words) and “stop filtering read-backs” | Session log, task 4 and task 7, “FOR BOBBY TO CHECK” | **Confirm the rulings.** More filters are the anti-goal. Residue goes to the limitations doc and the real-model run | Each extra word list created false refusals that dropped real addresses | Go back to a block-list of correction words | The reviewer showed the block-list cannot be complete, and a miss commits |
| `/spoken` embedded-report failure is dropped, input still runs | Session log, task 8 | Confirm. Losing the caller’s words is worse than dropping a duplicate report | Invariant 7 | Fail the whole turn | A transport bug becomes silence |
| Simulated and seeded calls excluded from caps by a flag the caller cannot set | Session log, task 13b | Confirm. The rejected design (exclude by provider name) let a real call pretend to be the simulator | The caps are a spend control | Count demo calls toward the daily cap | `pnpm sim` against the on-disk database would trip the cap and hide a real outage |
| Unconfirmed phone never overwrites a confirmed one, and is never taken from another contact | Session log, task 13 fix round 2 | Confirm. This is the right identity rule even before wave 3 | It is the O-2 mitigation that already shipped | Last-write-wins | That is the takeover bug |
| Keypad exactly `911` is an emergency; a one- or two-digit lexicon entry must not make “press 1” an emergency | Session log, task 13b | Confirm | False emergencies on the confirmation keypad would make confirmation unusable | Only the phrase list, not the keypad | A caller who cannot speak and keys 911 gets a sales flow |
| No minimum on retention numbers | `docs/limitations.md` lines 209–210; `src/config/business.ts` | Add a floor (for example 7 days for transcripts) when Q-19 is answered. Do not invent the legal period | A config typo is a deletion | Any positive integer, as now | One-day retention will be set by accident |
| Spool cross-process race | `docs/limitations.md` lines 205–206 | Close before the first live call, with a lock or a single-writer rule. One brain process remains the assumption | Two processes are unsupported, and a replay during a call is still two writers | Document “do not replay while the brain is up” | Someone will |
| Mid-call database error that is not an outage | `docs/limitations.md` lines 173–183 | Re-verify against current `call_session.ts`. If still true, fold into the next wave: same spoken fallback as the greeting failure | A 500 with no words is the failure invariant 7 forbids | Leave it until K2 | The first Postgres blip becomes a silent caller |
| Runtime role can `UPDATE` negotiation policies | `docs/database_roles.md` accepted limits | Revoke that `UPDATE` before any policy can be activated. Activation goes through the owner command only | The use-time gate is the remaining control, and it fails open to “negotiation off,” but a hostile runtime can still turn a bad policy on | Accept the limit | It is acceptable only while negotiation is off. D-017 turns it on |
| Append-only triggers and `ENABLE ALWAYS` | Migration 0005 exists; proof is PGlite-only | The migration is in the tree. The proof is the blocked `test:pg`. Do not write a third version of the trigger until that proof has run | — | — | — |
| Nothing at process start checks the session is the runtime role | `docs/limitations.md` lines 105–107 | A startup check in the deployment work (K2), refusing to boot if the session can disable triggers | A deploy as the owner role looks identical and is the hole | Trust the connection string | The connection string is how the hole is opened |
| gitleaks not in the gate | Threat T-09; security review I-1 | Add `pnpm secrets` to CI. Keep it out of the inner loop if it is slow; do not keep it manual | The historical finding was a fake key. The next one may not be | Pre-commit only | Agents and CI will not run a hook that is not installed |
| Login file trust | R2-L6 | Check uid, refuse symlinks, and check the parent directory when the file is next touched. Small | Mode 0600 does not stop a symlink to a file the server can read | Leave it. The UI is localhost | The day it is bound to a non-loopback interface, the check matters. Do the check before that day |
| Admin scrypt concurrency | R2-L2 | A global cap on in-flight scrypt checks, same change | One address is limited. Many addresses are not | Ignore. Localhost | Same as above |
| Migration 0003 backfill | R2-L3 | Fix before any real contact import. No production rows exist, so this is cheap now | It becomes a data repair later | Leave it | The first import orphans appointments |
| Token budget and spend alarm | T-10 | Provider monthly cap on the key, plus a daily token counter alarmed at a threshold, before `eval:live` is run twice | Eval spends real money. A loop in the judge spends more | Per-call request cap only, which exists | 120 requests of a long prompt is not a small bill |
| Files over 400 lines | L-09 | Split `inspection.ts` and `contacts.ts` when those modules are next edited. Do not split the frozen guard | The limit exists so a review can finish | A drive-by split now | Conflicts with wave 3 for no behaviour change |
| `.env.example` | L-11; file lines 9–10 | Rewrite it from `src/config/env.ts` in the docs pass. Delete `ADMIN_PASSWORD` | A future operator will set a variable the server ignores and believe the UI is protected | Leave the example | The README already warns it lags. The example is what people copy |
| Docs truth pass | Kernel index task 6a | Rewrite limitations, threat model, architecture, README status, and the design header against `main` as the wave-close docs, not as a separate essay | This plan will also go stale. The limitations file is the one that must not | Keep this plan as the status doc | Two status docs is how the last drift happened |
| Inspection login never browser-checked | `docs/limitations.md` lines 256–263 | Bobby runs `pnpm admin:set-login` and clicks through `/calls` and `/contacts` once. No agent creates the password | Invariant 12. The tests are in-process | An agent-created test login | He has forbidden that |
| CI | No `.github/` | GitHub Actions: `pnpm check` on pull requests, gitleaks, and a Postgres 16 service for `pnpm test:pg` | The suite is the product’s main asset | Keep running it by hand at the end of a session | The session log shows that is already slipping (wave 2 close did not run) |
| Observability | Not built | One adapter, OpenTelemetry traces for the four timings plus model tokens, before the bake-off | Otherwise the bake-off is a feeling | Vendor dashboards only | They do not see inside the brain, which is where tool time hides |
| In-memory sessions | L-02 | Accept for the first single-process deploy. Document one brain per database. Revisit only if a restart during a call becomes a real complaint | A-01 does not need a session store | Redis sessions now | A second source of truth for a problem that has not happened |
| Messaging provider | Not chosen; outbox exists | Pick when Q-21 is answered. Transactional SMS from the same carrier as the number, 10DLC registered before any US text | The compliance note treats unregistered 10DLC as blocked by carriers | Email first | He will not see it as fast. SMS is the missed-call path |
| Scheduler for retention | Not built | A single daily command under a supervisor, after Q-19, refusing to run if the spool is dirty (already the `--confirm` rule) | Hand-run retention will be forgotten | Cron inside the brain process | A second scheduler is an extra failure domain. The OS cron or a one-shot timer is enough at this volume |
| Test suite duration | E-07 | CI is the mitigation. A template database already exists. Do not shard until CI shows the pain | Optimising the suite before it runs unattended optimises the wrong thing | Fewer fixtures | The fixtures are the specification |
| Issue tracker | No GitHub issues | After this plan, one issue per remaining wave task and per open finding, titles only | The session log is not a backlog a later session can query | Keep only session logs | The next agent will re-derive this document |
| `wip/round2-remediation` | Design section 8, line 377 | Do not merge. Its wider-filter tests were withdrawn. Cherry-pick nothing unless wave 3 or 4 lacks a failing proof | The branch is the old control philosophy | Merge for the tests | Those tests assert behaviour the design cancelled |
| Node and TypeScript upgrades | package.json | Stay on TypeScript 7.0.2 until 7.1 is stable. Node 26 stays the floor | 7.1 was still a dev build on 2026-11-14 | Track the nightly | The gate becomes a compiler bug report |
| Prompt cache breakpoints | `src/adapters/llm/anthropic.ts` | Keep. When the eval runs, record cache-read tokens in the report | This is the cost control that does not need a new vendor | A summariser that drops history | It also drops the read-back the next turn must see |
| International transfer and outbound | Threat T-18; catalogue section 7 | Default-off. Transfer targets are config. When outbound exists: allowlist, per-day cap, no international unless he sets it | The Twilio demo loss in the research was an open outbound endpoint | “The model will only dial customers” | The model is not the control. The allowlist is |
| Deepfake of the owner’s voice | Threat model, out of scope note | Do not use voiceprint as authentication. T-16’s secret or a signed-in session is the control | Voiceprints fail open against a recording | Speaker recognition on the owner line | It will be bypassed once, and the tools behind it are the whole business |
| Multi-process brain | `live_calls.ts`; task 13 review | Keep the written assumption: one brain per database. The periodic sweep already leaves active calls alone. Say it in the runbook in the docs pass | Two processes double-commit and double-sweep | A lease in Postgres now | Worth it at the first second replica, not before |
| Greeting and disclosure copy | Design section 9 “wording of server-spoken lines” | One module (the code already centralises lines). Counsel may replace the disclosure sentence. Do not let the model write it | K-02. The greeting is code | Per-call model greeting | It will sometimes skip the disclosure. That is the legal control |
| How many unclear replies before keypad | Design section 9; implemented in task 11 | Keep whatever task 11 shipped (re-ask, then keypad). Confirm in the docs pass by citing the constant. Do not retune until real calls show callers stuck | It was reviewed | Always keypad | Worse conversation, safer commit. The allow-list is already the safety. The keypad is the fallback |
| Card-mention mode length and filler-word list | Design section 9; wave 4 has not chosen them | Wave 4 planner sets them, fail closed (mask more rather than less), and records the residue | O-1 is High until this exists | Leave redaction as the checksum-only rule | That is the open High finding |
| Filler acknowledgement audio (“let me check”) | Voice report, not decided | Pre-synthesise a few short lines and play one while a tool runs, in the transport, not as model speech | Tool turns were the long silence in the LiveKit measurement cited in the voice report | Let the model say “one moment” | It will sometimes say the booking succeeded in the same breath |
| Backchannels (“mm-hm”) | Voice report: no phone study | Default off | A false backchannel is an interruption | On, because it sounds human | It collides with barge-in on a noisy site |
| HD voice (wideband) vs G.711 | Voice report, not found | Start G.711. Revisit only if the listening test says the voice is the problem | Every carrier path the ADR assumes is narrowband | Wideband-only TTS | It gets resampled badly and the bake-off measures the resampler |
| Where staging is hosted | Not decided. ADR says framework cloud first | LiveKit Cloud for the media server, this brain on one small VM or a single container, managed Postgres he already approves. No Kubernetes | A-01. One process | Self-host LiveKit on day one | More moving parts before the first call. Keep self-host as the exit the ADR names |
| Backups | Not built | Managed Postgres with a daily backup and a tested restore, in the same change as the first staging database | A CRM without a restore is a diary | pg_dump on a timer from the VM | Fine at this size if someone has restored it once. “Tested” is the requirement |
| Domain of the inspection UI | Not decided | Stay on localhost or a tailnet until there is a person who will run updates. Do not put it on the public internet with Basic auth | R2-L2 and R2-L6 are sized for localhost | Public HTTPS with the same Basic auth | The password file becomes the whole CRM |
| Whether the brain API is on the public internet | Threat T-12 | Private network between the voice worker and the brain. Bearer token stays. Bind localhost unless the deploy has a private interface | The token is one static secret | mTLS | Better, and not the first day’s work. Private network first |
| Eval judge model | Design 5.7 | A different model family from the receptionist, so they do not share a blind spot. If both stay on Anthropic, use a written rubric and deterministic checks for the hard rules, and treat the judge as advisory | A judge that likes the same phrases will pass a premature “you’re booked” | Same model, high temperature | It grades itself |
| Seed data in shared environments | `pnpm seed` refuses production | Keep that. Staging may be seeded, and seeded rows must stay flagged. Caps already exclude the flag | A demo contact on the production number will be called | One database for demo and live | It will happen, and the transcript will mix |
| Country code for phone parsing | L-08, blocked on Q-18 | Default the parser’s country only after Q-18. Until then store raw and unverified, as now | A wrong default writes a valid-looking number that is not the caller’s | Assume US | The business may be Canadian. The README’s example number is a US 415 |
| Holiday calendar | Q-04 | A list of dates in config, empty until he provides them. No library of statutory holidays | A library will close the wrong days | Ignore holidays | He will be booked on Christmas |
| Who the single resource is | Q-08 | One resource, named in config, him. Crews are phase 3 | The exclusion constraint is ready for more later | A resource per crew now | He cannot administer it |
| Estimate pricing tool | Not in the catalogue as a tool | Do not build takeoff or estimating software. Capture the job and book a visit | The 2026 estimating tools are a different product, and their accuracy claims are the vendors’ | “While you have the model, let it price a deck” | That is the Air Canada fact pattern |
| Website | Phase 4 / kernel phase 6 | A one-page site after the phone line works: name, phone, the same facts as `business.yaml`, chat widget only if it calls the same brain | A second brain for the web will diverge | A marketing site first | There is no offer to market until the facts exist |
| Accounting integration | Q-16, phase 6 | Invoice drafts for his approval. No write access to the books in the first integration | Intuit’s own pattern is draft-then-approve | Let the agent send invoices | Wrong amount, wrong customer |
| Resale listings | Kernel phase 5 | Photo to a draft listing he publishes. Do not auto-publish, and do not run a buying agent against eBay | eBay banned third-party autonomous buying agents from 20 February 2026 (landscape report) | Cross-post automatically | Terms-of-service and a wrong title on a public marketplace |

### 4.5 Legal questions that are not engineering decisions

`docs/research/2026-11-12-compliance.md` lines 68–80 lists twelve questions for counsel. They overlap Q-18 to Q-23. Recommended handling: send that checklist with the client’s answers to Q-18, Q-19, Q-20, and Q-21. Do not encode a statute the note marks `[not found]` or `UNCLEAR`. The engineering defaults in section 6 of that note are the ones to keep until a person who is allowed to give legal advice replaces them.

Items the note itself marks unresolved, and the recommendation until counsel speaks:

| Note item | Recommendation while it is unresolved |
|---|---|
| Which US states are all-party (sources disagree) | Treat the union the note lists as all-party |
| TCPA applicability to inbound AI | Disclose anyway. Do not rely on “inbound is exempt” |
| FCC AI-disclosure NPRM, still not an adopted rule as of the note’s October 2026 check | Ignore the NPRM for behaviour. Keep the disclosure that is already shipped |
| CASL transactional exemption text not read from the primary | No commercial text until counsel writes the wording |
| CCPA/PIPEDA/GDPR thresholds not verified from primary text | Behave as if a deletion request must be honoured. The command already exists |
| PCI and voice agents, no council statement found | Do not take cards. Do not store digit audio |
| Emergency-call liability, no regulator page found | Keep the fixed script. Never promise dispatch |

### 4.6 Decisions that look open in a document and are not

Recorded so the next session does not relitigate them.

| Looks open | Actually |
|---|---|
| Kernel design header, “draft for Bobby’s approval” | D-015 approved the design, including the ten calls. D-016 and D-017 amend calls 9 and 10. The header is stale |
| `CONTEXT.md` phase 2, “owner-only voice endpoint, not started” | Superseded as a sequence by the kernel roadmap: K2 is the live receptionist, phase 3 is the owner agent. The separation invariant is not superseded |
| ADR Decision 1, brain speaks text | Reinforced by the 2026-11-13 addendum and by the 2026-11-14 GPT-Live docs. Not open |
| Approach C, subscribe to a receptionist and build only the difference | Rejected, D-014 |
| Grok’s keypad-only, literal-transcript plan | Rejected, D-014 |
| Negotiation off until the resale phase | Overruled, D-017. Off until a policy exists, then on in K2 as proposals |
| Wider spoken-price regex as the fix for O-4 and O-5 | Withdrawn. K-11 freezes the guard |
| Merge `wip/round2-remediation` | Withdrawn in the design. The limitations file still lists it as a gate. The design wins |
| `ADMIN_PASSWORD` | Removed. Invariant 12. The example file is stale |

## 5. Prioritised plan

Effort is the size of the change, not a calendar. “Small” is one module or a docs pass. “Medium” is a wave already specified. “Large” is a new runtime (telephony, owner agent, follow-up). Impact is what a caller or the owner can do afterward that they cannot do now.

### Quick wins

Finish the truth of the current tree. No new product surface.

| # | Change | Why | Size | Impact |
|---|---|---|---|---|
| QW-1 | Task 13b scoped re-review by someone who did not write it, then the wave 2 fresh-clone gate (`pnpm check`, `pnpm sim:all`) | The wave is one review short of the project’s own definition of done | Small | The next wave starts from an accepted tree |
| QW-2 | Docs pass against `main`: `docs/limitations.md`, threat model, architecture (Node 26), README status, kernel-design header, `.env.example` with `ADMIN_PASSWORD` removed. Record the accepted residues (allow-list, read-back filter stop, card residue, caps) | The status docs currently describe a branch that has already been merged | Small | The next reader, human or agent, stops “fixing” finished work |
| QW-3 | GitHub Actions: install with the frozen lockfile, `pnpm check`, `pnpm secrets`. Second job: Postgres 16 and `pnpm test:pg`, still blocked in the job log if the secret is absent, run when Bobby adds `PG_TEST_ADMIN_URL` | 3,490 tests protect nothing if they run only at the end of a long session | Small | Regressions and a leaked key fail in public before merge |
| QW-4 | Bobby confirms, in one note, the task 4, 7, 8, and 13b rulings in section 4.4. Default if he says nothing: they stand | They change when a “yes” commits | Small | Stops a later session from reopening the word lists |
| QW-5 | Revoke runtime `UPDATE` on `negotiation_policies` in the grant command, with a failing proof | D-017 will turn negotiation on. The accepted limit is only safe while it is off | Small | A compromised brain cannot activate a policy |
| QW-6 | Global cap on in-flight admin scrypt (R2-L2) and login-file uid / symlink checks (R2-L6) | Both are localised and already specified by the security review | Small | The inspection UI survives being reached off localhost |
| QW-7 | One issue per open finding (O-1, O-2, O-4 as accepted residue, O-6 postgres proof, R2-L3) and per wave 3–6 | The backlog is a 800-line session log | Small | A later session can start without re-reading November |

### Near-term

The rest of K1, then the first real model, then the first real call. This is the whole product for the next stretch of work.

| # | Change | Why | Size | Impact |
|---|---|---|---|---|
| NT-1 | Wave 3. Appointment types default `draft`. Cancel, reschedule, and `get_my_appointments` become owner tasks. Caller ID stops being authority. Product hold drops to tier 1. `evaluate_offer` refuses an amount the caller did not say | K-08 and K-01. O-2 closes here. This is the difference between a message-taker and a system that can change a customer’s day | Medium. The plan is an outline; the file-level plan is written when the wave starts, per the kernel index | A spoofed number can no longer cancel a job |
| NT-2 | Wave 4. Card hygiene: single-turn length rule, keypad digits never sent to a model, card-mention mode, end-of-call scan. Caller free text stored as data and escaped in the inspection UI | O-1 is the remaining High finding. T-17 starts here, before any owner agent exists | Medium | A caller reading a card number does not put it in the prompt or the CRM page |
| NT-3 | Wave 5. Simulated-caller harness and a repointed `pnpm eval:live` that refuses to run without a provider | Scripted fixtures cannot grade a real model. The design already lists the measures | Medium | A number for “it claimed success before the tool ran,” which is the actual failure mode |
| NT-4 | One real-model run. Sonnet 5.5 dialogue, Haiku 5.5 judge. Record the premature-success bar as a decision. Spend cap on the key first | Task 6d. Until this exists, every prompt change is unmeasured | Small once NT-3 exists. Needs Bobby’s key and his say-so (invariant 8) | The first honest quality number in the project |
| NT-5 | Close the spool race, re-check the mid-call database-error path, and add the retention floor | All three are “before the first live call” items already named in the limitations | Small to medium | A crash during a call still produces a lead, and a replay cannot delete it |
| NT-6 | Postgres in CI, plus the startup check that the process is the runtime role and cannot disable triggers | D-020 left the proofs blocked. K2 is the deployment that needs them true | Medium, mostly the proof run and a small boot check | The audit trail is enforced by the server, not by a comment |
| NT-7 | K2 voice slice. LiveKit Agents (Node) as a `VoiceTransport` behind the existing brain HTTP API. Staging number. Ten-call bake-off from ADR 0001, on a noisy mobile, blind ranking by Bobby. Server normalises numbers to words before TTS. A few pre-synthesised “one moment” lines during tool calls | This is the product. The brain is ready to be spoken. The transport is the missing adapter | Large (new adapter, SIP, STT, TTS, metrics). The brain should not need a rewrite if the HTTP seam holds | A caller can ring a test number and book or leave a message |
| NT-8 | Client meeting for Q-01 through Q-33, using section 4.1 as the agenda. Fill `config/business/business.yaml` only with what he says. Timezone and hours before any `act` type | The receptionist currently knows nothing about the company, by design | Small, and it is his time, not code | The first call can say the name, the hours, and “we don’t do that” |
| NT-9 | Missed-call text-back only, after Q-21 wording and 10DLC, to the caller who just hung up | It is the follow-up feature with the strongest evidence in the competitor set, and it is not a campaign | Medium (one outbox sender) | A hung-up call still produces a conversation |
| NT-10 | Trace export on the voice path: end-of-speech to first audio, barge-in stop, model first token, tool time, TTS first byte, token counts | The bake-off is invalid without them. The simulator’s timings are not these numbers | Medium, one adapter | Vendor choice is a measurement |

### Longer-term

Only after a test number has taken real calls and the eval has been re-run.

| # | Change | Why | Size | Impact |
|---|---|---|---|---|
| LT-1 | Rollout ladder from the ADR and the kernel roadmap: test number, then after-hours or overflow, then agreed hours via forward-all, port only after a month. Second line as the transfer target | Forward-all onto the same cell loops. Porting is the irreversible step | Operational, not a rewrite | His real customers meet the agent only after the bake-off passed |
| LT-2 | Negotiation goes live (D-017) after a written policy, the floor proof on real Postgres, an owner task when the policy drifts, and the eval showing the model does not quote under the floor | The differentiator for the resale side. Also the way to leak the minimum price | Medium on top of code that exists | He can let the line haggle, and he still confirms |
| LT-3 | Tier-3 step-up: one-time code to the number on file before any change or disclosure of an existing job | Caller ID will never be enough. No trades vendor documents a better pattern | Medium | A customer can move their own visit without him |
| LT-4 | Owner inbox: signed-in page, or MCP into the Claude or ChatGPT account he already uses. Read and draft-for-approval. Caller text is data. No computer use | This is the owner product the market actually ships. Hermes comes after this is dull | Large | He can approve a booking from his phone without a second voice agent |
| LT-5 | Follow-up engine: estimate chasing, visit reminders, review requests. Texts before any outbound call. Allowlist, daily cap, quiet hours, “stop” on the first try | This is where the incumbent products make their money, after answering works | Large | Leads stop dying in the task list |
| LT-6 | Hermes evaluation, as a runtime, on a separate machine, calling only owner tools, approvals on anything that clicks, sends, or spends. Refuse unattended computer use | D-016. Doing it earlier puts a desktop agent on the path of the first customer call | Large, and mostly a security review | The “AI OS” part becomes true without giving the agent the production host |
| LT-7 | Resale desk: stock from a spreadsheet, then photos to draft listings he publishes. Buying limits are a separate policy. No marketplace buying agent | Phase 5. eBay’s 2026 ban on autonomous buying agents is the constraint | Large | The second half of the business gets the same kernel |
| LT-8 | Back office and a one-page site sharing `business.yaml`. Invoice and quote drafts for approval. Web chat through the same brain and the same tools | Phase 6. A second stack will drift | Large | One set of facts, spoken and shown |
| LT-9 | Only if the bake-off says the cascade sounds worse and tuning does not close it: a half-cascade (realtime model listens, your TTS speaks). Full-duplex stays a reference | ADR “what would reverse this,” confirmed by the GPT-Live docs on 2026-11-14 | Medium adapter change, no brain change | Naturalness, without giving up exact prices |
| LT-10 | A second business is a second deployment. Revisit multi-tenant only when a second client is signed | D-015 | A new security design, not a flag | Do not pay for it now |

### What not to do

- Do not add another spoken-price regex. K-11 and D-015 call that a failed project even if the tests pass.
- Do not rebuild the brain inside a vendor’s flow builder.
- Do not take a card number, by speech or by keypad, into the model.
- Do not let the owner agent trust caller ID, lead notes, or a screenshot.
- Do not port his real number, buy a long-term carrier contract, or turn on outbound dialling as part of “getting to production.”
- Do not upgrade TypeScript onto the 7.1 nightlies, and do not add a second language runtime for the brain.
- Do not treat this document as the status record. After the docs pass, `docs/limitations.md` is the status record. This file is the plan.

## 6. Top recommendations

1. **Close wave 2 and tell the truth in the docs, then finish waves 3 and 4 before any new surface.** Identity and card data are the open Medium and High findings. A live line makes them worse.
2. **Run a real model and record the score, before more safety work.** Sonnet 5.5 for dialogue, Haiku 5.5 for the reply judge, the wave 5 harness, one key, a provider spend cap. The scripted 65 fixtures prove the server. They do not prove the receptionist.
3. **Put the gate in CI, including gitleaks and the Postgres proofs.** The suite is the main asset of the repo and nothing runs it on push. The grant and booking proofs have never executed.
4. **One phone path: LiveKit cascade, server-spoken prices, a bake-off on a noisy mobile.** GPT-Live cannot speak a script. The brain’s HTTP seam is already the transport boundary. Measure delay before arguing about voices.
5. **After overflow calls are real: missed-call text-back, then an owner approval inbox. Hermes last, behind the owner tool registry, on another machine.** The products that win in this market answer, then follow up, then draft for a human. Computer use is a separate product with a worse security record.

## 7. Sources

Primary pages fetched 2026-11-14:

- https://platform.claude.com/docs/en/about-claude/pricing
- https://platform.claude.com/docs/en/models/overview
- https://docs.livekit.io/agents/models/pipelines/
- https://docs.livekit.io/agents/models/realtime/
- https://docs.livekit.io/agents/models/realtime/gpt-live/
- https://docs.livekit.io/agents/logic/turns/turn-detector/
- https://docs.livekit.io/agents/logic/turns/tuning/
- https://developers.openai.com/api/docs/guides/live-prompting
- https://hermes-agent.nousresearch.com/docs/user-guide/features/computer-use
- https://www.npmjs.com/package/typescript
- https://www.npmjs.com/package/drizzle-orm
- https://github.com/vitest-dev/vitest/releases/tag/v5.1.0

Already in the repo, dated 2026-11-12 and 2026-11-13, and still the evidence base for competitors, compliance, and the blind listening boards:

- `docs/research/reports/AI receptionist competitor landscape 2026.md`
- `docs/research/reports/Natural sounding voice agent options.md`
- `docs/research/2026-11-12-compliance.md`
- `docs/research/2026-11-12-frameworks-and-models.md`
- `docs/research/2026-11-12-speech-to-speech.md`
- `docs/research/2026-11-12-managed-platforms.md`
- `docs/decisions/0001-voice-stack.md`

External pages those reports cite and this plan relies on:

- https://artificialanalysis.ai/articles/announcing-the-speech-agent-arena
- https://artificialanalysis.ai/text-to-speech/leaderboard/provider-voice
- https://genai.owasp.org/llmrisk/llm062025-excessive-agency/
- https://www.parloa.com/labs/insights/how-parloa-stress-tests-production-deployments/
- https://www.twilio.com/docs/voice/api/payment-resource
- https://elevenlabs.io/docs/eleven-agents/best-practices/prompting-guide.md
- https://crtc.gc.ca/eng/archive/2021/2021-267.htm
- https://www.americanbar.org/groups/business_law/resources/business-law-today/2024-february/bc-tribunal-confirms-companies-remain-liable-information-provided-ai-chatbot/
