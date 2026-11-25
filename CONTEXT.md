# Nick AI OS — workspace routing (Layer 1)

Read `CLAUDE.md` first. Stable references live in `references/` (today only the emergency
lexicon), `config/business/`, `src/config/business.ts` and the documents named in the table
below (Layer 3). Per-run output lives in each stage's `output/` and in `docs/sessions/`
(Layer 4). Never mix them.

| Task | Go to |
|---|---|
| New feature or phase | `stages/01_discovery` → `02_spec` → `03_plan` → `04_failing_proof` → `05_implement` → `06_verify` → `07_review` |
| Bug | `01_discovery` (reproduce) → `04_failing_proof` → `05_implement` → `06_verify` → `07_review` |
| Release, staging call, deploy | `stages/08_release` (human-only) |
| Wiki page, log, lessons, handoff | `stages/09_record` |
| Locked decisions (ADRs) | `docs/decisions/` and append-only `knowledge/decisions.md` |
| What the client still has to tell us | `docs/decisions/open_questions.md` |
| Follow-up, review, reactivation and status functions (the 30), by phase | `docs/superpowers/plans/2026-11-14-automation-functions-plan.md` |
| Plan deviations | `docs/plan_errata.md` |
| Honest state of the product | `docs/limitations.md` |
| Vendor research with sources | `docs/research/` |
| Architecture, data model, threat model | `docs/architecture.md`, `docs/threat_model.md` |
| Business facts the receptionist may state | `config/business/` (validated by schema; unknown stays unknown) |
| Security controls | `docs/threat_model.md` |
| Thresholds and limits (call caps, turn limits, retention, fixed lines) | `src/config/business.ts` (defaults and schema), `config/business/business.yaml` (values) |
| Emergency lexicon | `references/emergency_lexicon.yaml` |
| Conversation policy and the kernel design (LLM-first, tiers, roadmap, requirements for K1) | `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` |
| The K1 plans, by wave and task | `docs/superpowers/plans/2026-11-13-k1-kernel-index.md` |
| What a construction business's receptionist needs to handle (proposal and meeting agenda for K2) | `docs/superpowers/specs/2026-11-13-receptionist-capability-catalogue.md` |
| Database owner and runtime roles (three roles since 2026-11-24: owner, runtime, office), append-only audit tables | `docs/database_roles.md` |
| The phone line and real messages (carrier, delivery worker; every account and switch is Bobby's) | `docs/runbooks/carrier.md` |
| Bobby's real testing (what to start, try and write down) | `docs/runbooks/test_day.md` |
| Agentic recipe: task classes, autonomy rungs and their never-lists | `docs/agentic_recipe.md` |
| Session logs; to start a new session, paste `docs/sessions/RESUME-PROMPT.md` | `docs/sessions/` |
| Review reports (security, correctness, audits) | `stages/07_review/output/` |
| Direction decided by a council of models (question, answers, rankings, the chairman's answer) | `docs/council/` |

## Phases of the product

| Phase | Scope | Spec | State today |
|---|---|---|---|
| 0 | Discovery, voice-stack evaluation, plan | `docs/decisions/`, `docs/research/` | Done as documents |
| 1 | The first receptionist, minimal CRM and inspection UI | `docs/superpowers/specs/2026-11-12-receptionist-core.md` | Built; parts of its spec are superseded by the K1 kernel design (D-014, D-015) |
| K1 Kernel and truth pass | The LLM-first kernel, the uncontested fixes, documents made true, one real-model evaluation at acceptance | `docs/superpowers/specs/2026-11-13-llm-first-kernel-design.md` (section 6), `docs/superpowers/plans/2026-11-13-k1-kernel-index.md`, `knowledge/decisions.md` D-015 and D-045 | Wave 1 done; wave 2 closed 2026-11-18 at the simulation layer only (D-070; the last three lanes merged as `840e3ce`, `ae24be2`, `0590587`; registered limits in `docs/limitations.md`, section "2026-11-18: wave 2 closed"). Merged since, 2026-11-21, also at the simulation layer only: sweep C `7639d24`, `pnpm preflight` `933c01b`, `pnpm voice:loop` `3ab2a39` (`docs/limitations.md`, section "2026-11-21: sweep C ..."). Wave 3 (`w3/policy`) is under way in its lane and not merged; waves 4 and 5 and acceptance not started. Never a real model, call, hosted CI or deployed database |
| K2 Live receptionist and messaging | Voice transport, text messaging, negotiation once a pricing policy is approved | design section 6; D-017; automation plan section 4, order 2 | Built, simulation only, off by default (2026-11-24, lane `turns` and lane `carrier`, `docs/sessions/2026-11-24-lane-turns.md`, `...-lane-carrier.md`): the call's turn handling (barge-in, spoken fill-in line, read-back and backchannel rules, speech rendering in the test phone), a Twilio ConversationRelay transport (`pnpm carrier`), inbound texts, SMS, WhatsApp and email senders and a delivery worker (`pnpm deliver`); negotiation runs against an activated policy (`pnpm policy:activate`). Lacks: a real call or message, an account and number (Bobby's), a public address, measured latency, a real model run, the vendor's acceptance of the wire format, WhatsApp templates, voicemail transcripts. Limits: `docs/limitations.md` FL-1 to FL-20 |
| 3 Owner agent and approvals inbox | A private voice and text agent for the owner (Hermes Agent evaluated first), approvals inbox | design section 6; D-016; automation plan section 4, order 3 | Built, simulation only (D-080, D-087, D-088; `docs/sessions/2026-11-24-owner-agent.md`, `...-lane-ownerside.md`): our own orchestrator and specialists (`src/owner`, `src/tools/owner`), approvals by exact bytes (click, typed or spoken yes), `pnpm owner`, `pnpm owner:server`, the Assistant page, onboarding, practice calls, briefings, a Mac driver with one yes per task. Hermes Agent is not used (D-080). Lacks: any run with a live model, a microphone or a real click (Accessibility not granted), a security review of the whole, the container driver. Limits: FL-46 to FL-59 |
| 4 Follow-up engine, then 4a transactional, 4b relationship, 4c campaigns | The 30 automation functions | `docs/superpowers/plans/2026-11-14-automation-functions-plan.md` (section 4, orders 4 to 7); D-029 | Built in part, simulation only (migration 0008; `src/services/follow_ups`, 26 runnable triggers in `src/domain/automations/run/runnable.ts`): every function ships off, behind the owner's switch, into a SIMULATED outbox; since 2026-11-25 it runs by itself each minute (`pnpm clock`, migration 0018; `docs/runbooks/operations.md`, section 12), in the test drive too; the delivery worker can send only when its own settings are on. Lacks: any real send, the registry's `status` fields (still `not_built` for 19 entries; the code wins), proof scenarios for functions 16 and 26, an end-to-end run with a real provider. Limits: FL-79 |
| 5 Resale desk | Stock from photos, listings, buyer replies, the buying side | design section 6 | Built, simulation only (lane `resale`, `docs/sessions/2026-11-24-lane-resale.md`; migration 0012): stock intake, listing drafts, written buyer offers judged by the pricing policy, buying limits, sales and returns, inspection pages, owner tools. Lacks: posting anywhere, a real photo describer run, stripping photo metadata, a timer for lapsed holds. Limits: FL-38 to FL-45 |
| 6 Website (the design calls it back office and website) | Booking link, web form and chat; back-office drafts | design section 6; automation plan section 4, order 8 | Built, simulation only: the site (`pnpm site`, lane `website`, migration 0015) with estimate form, web chat, booking, calendar feed; the back office (lane `office`, migrations 0016 and 0017): price book, estimates, change orders, invoices, suppliers, job photos, money view, with the fixes of lanes `fixa` and `fixb`. Lacks: a browser walk, a deployed address, any send, estimate expiry, CRM import/export. Limits: FL-21 to FL-37 |

Order of work (D-045, Bobby, 2026-11-15): close wave 2 (done 2026-11-18, D-070), then waves 3 to 5 and
K1 acceptance, then K2, phase 3, phase 4, phase 6. What is next is the council's order (D-050).
*Overtaken 2026-11-24 (history, kept):* on Bobby's word ("get all the features working ... then we can do real testing") and the speedrun ruling (working features first, hardening after; `docs/council/2026-11-24-speedrun/README.md`) K2, phases 3 to 6 were built in one day in simulation, ahead of K1 waves 3 to 5 and acceptance. Wave 3 (`w3/policy`) is still not merged. The next step is Bobby's own testing (`docs/runbooks/test_day.md`).

Open for Bobby: the automation plan puts job records in phase 3 (order 3), while the design puts
the owner agent in phase 3 and the back office later (phase 6); which phase holds job records is
not decided.

Rules for every stage: approvals are recorded in the stage output; evidence is command
plus exit status plus output summary; nothing is invented ("unknown" is valid).
