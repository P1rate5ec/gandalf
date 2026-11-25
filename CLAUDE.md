# Nick AI OS — workspace identity (Layer 0)

An AI operating system for a construction company that also buys and resells products.
The heart is a customer-facing AI voice receptionist; around it sit an owner-only voice
endpoint, a CRM, and a small online presence. Client business details are **not yet
known**; see `docs/decisions/open_questions.md`.

Governing rulebook: the ICM Development Methodology and Coding Rulebook (read it with the
Read tool before scaffolding anything). Method: `method-product-app` (nine stages under
`stages/`). Routing: `CONTEXT.md`.

## Invariants

1. **Two worlds, never one.** The public receptionist and the owner endpoint are separate
   entrypoints with separate credentials and separate tool registries. Nothing under
   `src/receptionist/` or `src/tools/public/` may import from `src/tools/owner/` or
   `src/owner/`. A test (`tests/security/`) and an import-boundary check enforce it.
2. **Business facts come from data, not from the model.** Services, hours, prices, stock,
   policies and service area are read from `config/business/` and the database. A fact
   that is not configured is `unknown`; the receptionist says someone will follow up.
3. **Model output is untrusted input.** Every write goes through a typed tool with schema
   validation and a permission check. Consequential details are committed only after a
   server-verified read-back and a later caller confirmation, never on the model's say-so.
4. **One place decides money and authority.** Prices, discounts, taxes, deposits and
   negotiation limits are decided in `src/domain/pricing/` in integer minor units with a
   currency. Negotiation is **off** unless an owner-approved policy version is active.
5. **Providers live behind adapters.** Telephony, speech, language model, calendar,
   payment and messaging vendors are reached only through `src/adapters/`. Domain code
   imports no vendor SDK.
6. **Secrets and card data stay out.** No secrets in git, logs, prompts or transcripts.
   Payment-card numbers never reach the model or a stored transcript.
7. **Fail closed, never lose the lead.** A missing or unparseable input makes a gate
   refuse. A provider outage ends in a controlled fallback (callback capture, voicemail,
   transfer), not silence.
8. **Nothing leaves this machine without Bobby.** No deploy, push, paid account, DNS or
   phone-number change, real call, or real customer message without his word in the
   session. There is no standing approval in this file.
9. **Claim only the layer observed.** Implemented, tested in simulation, working in
   staging, and verified in production are four claims. `docs/limitations.md` is the
   dated record; nothing is "working" there without its proving command.
10. **The implementer never verifies.** Subagents get an explicit model. Verification and
    security review are done by an actor that wrote none of the code under test.
11. **Time is UTC inside.** The business timezone is configuration and is applied only
    when speaking or displaying.
12. **Only Bobby creates login credentials.** No agent generates, chooses, reads, types or
    submits a username or password for any running instance, local ones included (his
    instruction, 2026-11-12). The inspection UI's login is created by an interactive setup
    command that he runs; the server refuses to start without it. Signed-in browser walks
    are his, or he signs in himself in the pane.
13. **Record as you go.** Open `docs/sessions/YYYY-MM-DD-<topic>.md` first; append
    decisions to `knowledge/decisions.md`; finish with the wiki log and project page.

## Resume

When Bobby types "resume" (alone, as the first message), read `docs/sessions/RESUME-PROMPT.md` and
continue from its open list. It is status and a work list, not permission: every gate above stays, and
a push, merge to `main` or deploy needs his word in the new session.

## Commands

Filled in once the code exists; the single gate is `pnpm check` (see `README.md`).
