# Architecture

Dated 2026-11-12; revised 2026-11-15 against the code on `k1/kernel` at `177390c` (the first computer's
wave 2 and the second computer's money, lead and test changes). Decisions and their rejected options are
in `docs/decisions/` and `knowledge/decisions.md`. Nothing described here has run against a real model,
a real call or a deployed system; the diagram shows the target shape, and the voice transport, the owner
endpoint and the messaging provider in it are **not built**.

## System diagram

```mermaid
flowchart LR
  caller([Customer phone]) -->|PSTN| carrier[Carrier DID / SIP trunk]
  cell([Client's existing cell number]) -. call forwarding .-> carrier
  carrier --> voice[Voice transport adapter<br/>speech in, speech out, turn-taking, DTMF, transfer]
  voice -->|caller turns, events| brain[Receptionist brain<br/>public scope only]
  brain -->|text to speak, actions| voice
  brain --> llm[LLM adapter]
  brain --> ptools[Public tool registry]
  ptools --> svc[Application services]
  svc --> dom[Domain rules<br/>scheduling, pricing, negotiation, safety, state machines]
  svc --> db[(PostgreSQL<br/>CRM, calls, audit)]
  svc --> outbox[Messaging outbox<br/>approval-gated]
  owner([Owner]) -->|separate number or app, strong auth| ownerep[Owner endpoint<br/>separate process and credentials]
  ownerep --> otools[Owner tool registry]
  otools --> svc
  admin([Admin browser]) --> inspect[Inspection UI<br/>read-only, authenticated]
  inspect --> db
  brain -. on DB outage .-> spool[Fallback lead spool<br/>append-only file]
```

The dashed owner side is not built (the owner agent, phase 3 since D-016; it was called Phase 2). The two registries share services and domain rules but
never share a process, a credential, or an import path (invariant 1).

## Why this shape

- **The brain is ours and speaks text.** Dialogue policy, tools, guards and persistence do
  not know which vendor carries the audio. A voice vendor plugs in at one seam
  (`VoiceTransport`, planned; no such file exists, the seam today is the brain HTTP API), so the vendor decision can be made by measurement and reversed later.
- **The model interprets; services decide.** The model can only request typed tools. The
  server validates arguments, checks scope, enforces read-back before commit, computes
  prices and availability, and writes the audit trail.
- **A modular monolith, not services.** One TypeScript package, one database. Volume is
  tens of calls a day (A-01). Module boundaries are import rules, checked by `pnpm boundaries` as part of `pnpm check`; no CI exists. Splitting
  later is cheap; operating five services now is not.

## Stack

| Piece | Choice | Reason | Rejected |
|---|---|---|---|
| Language | TypeScript, strict, Node 26+ (`package.json` `engines` `>=26`, `.nvmrc` `26`) | Rulebook default for event-driven services; one language for brain, tools, admin and later website | Python (better only if the voice framework forces it; the brain is reachable over HTTP either way) |
| HTTP | Fastify | Typed, schema-first, small; websocket support when a telephony media stream needs it | Express (untyped by default), Next.js for the API (ties the brain to a web framework) |
| Database | PostgreSQL | Transactional booking, constraints for no-double-booking and idempotency, append-only audit by trigger | SQLite (weak concurrency story for two processes), a hosted CRM (lock-in, cannot enforce our invariants) |
| Local and test DB | PGlite (Postgres in-process) by default, real Postgres when `DATABASE_URL` is set | A fresh clone runs the full suite with no Docker or service | Docker-only tests (slower feedback, more setup) |
| Data access | Drizzle ORM with SQL migrations | Types without codegen; hand-written SQL for constraints and triggers is first-class | Prisma (cannot express exclusion constraints or triggers in its schema) |
| Validation | zod | One schema for tool arguments, config, env, HTTP | — |
| Tests | Vitest | Fast, TS-native | — |
| Lint and format | Biome + `tsc --noEmit` | One fast tool | ESLint + Prettier (two tools, same outcome here) |
| Package manager | pnpm, lockfile committed | Installed, strict | — |

## Modules

```text
src/
  domain/         pure rules, no I/O: contact, scheduling, pricing, lead, safety, confirmation
  db/             schema, migrations, client factory (PGlite | Postgres)
  services/       transactional use-cases: intake, lead_status, tasks, booking, catalog, negotiation,
                  calls, pending actions (commit, settle, close), spend caps, retention, spool replay,
                  audit, outbox, inspection; owner/ holds policy activation (owner side only)
  tools/
    registry.ts   typed tool definition with a scope and a harm tier
    public/       the only tools the receptionist can see (17)
    owner/        not built (the owner agent, phase 3); never imported by public code
  receptionist/   call session, dialogue loop, prompt builder, confirmation flow, reply check, keypad
                  flow, look-ahead, spoken reports, fallback modes
  adapters/       ports and implementations that exist: llm, reply_judge, messaging (disabled), clock,
                  ids, logging, spool. voice and telephony are not built (the `VoiceTransport` seam in
                  the diagram is the brain HTTP API; no adapter code exists)
  http/           public brain API, admin inspection UI
  config/         env and business-config loaders
tests/            unit, contract, integration, e2e (conversation fixtures), security
config/business/  what the receptionist may say (Layer 3)
```

Import rules as `scripts/check_import_boundaries.ts` enforces them (D-030, SEC-8, fix rounds 1
to 3 of the 2026-11-16 review; the rule, layout and package tables are in
`scripts/import_boundaries/rules.ts`, each rule with its id and invariant):

- Readers: what a file imports is read twice, independently. The first reader is the parser that
  runs the code: the esbuild that `tsx` depends on, loaded from the real folder of
  `node_modules/tsx`. It is not declared in `package.json`, because declaring it makes pnpm
  re-resolve vite's peers (esbuild is one of them); it follows `tsx` on an upgrade. If it cannot
  be found or loaded, lies outside `node_modules`, or is not the esbuild `pnpm-lock.yaml` pins for
  the installed `tsx`, the check stops with one violation [reader-unavailable]. The second reader
  is the checker's own lexer. The rules see the union of both. A file esbuild cannot parse is
  refused; a file only the lexer cannot read is not, and its type-only imports (which esbuild
  erases) are then found by a plain pattern. What loads code without an import (`eval`,
  `Function`, `.constructor`, `createRequire` and the rest of one shared word table,
  `scripts/import_boundaries/loading_words.ts`) is also read twice: by the lexer's token scan,
  and by plain word patterns over esbuild's own printed output of each file, with types erased
  and no comment left in it (a file esbuild cannot print is refused).
- Direct rules, per import: `domain` imports only `domain` plus `zod`, `libphonenumber-js` and
  `yaml`, so no adapter, service, http, cli, db, Node built-in or vendor SDK [domain-pure];
  `services` import `domain`, `db`, `config`, other `services` and adapter ports
  [services-layer]; `tools` import `services`, `domain`, `tools`, `config` and ports
  [tools-layer]; `http/admin` reads through `services`, `domain` and `config`
  [http-admin-layer]; `http/phone` (the test phone) reaches the
  brain only over HTTP [http-phone-layer]; `http/carrier` (the phone line) does the same and
  imports no vendor adapter [http-carrier-layer]; `http/site` (the public website) reaches `services`,
  `domain`, `config` and `http/shared`, and the brain only over HTTP [http-site-layer]; `http/brain` reaches `receptionist`, `tools`, `services`, `domain`,
  `config`, `http/shared` and ports [http-brain-layer]; `http/shared` imports only itself and
  ports [http-shared-layer]; `services/owner` is importable only from the owner side and `cli`
  [owner-services-only]; vendor SDKs only under `adapters/`, `src/evals` included
  [vendor-sdk-only-in-adapters]; database packages only under `db/` and `services/`
  [db-packages-only-in-db-and-services]; every other package only where the folder's row of the
  package allow-list names it, a list derived from what each folder imported on 2026-11-16
  (`@anthropic-ai/sdk` only in `adapters/llm`, `adapters/reply_judge` and `adapters/eval_models`;
  `pg` and `@electric-sql/pglite` only in `db/`; `drizzle-orm` in `db/` and `services/`;
  `fastify` only in the `http` servers; the receptionist, the owner folders and
  `http/shared` import no package), so a new package needs a deliberate edit of the table
  [package-not-allowed]; no development dependency, except a type-only import (erased at run
  time, so it loads nothing) [dev-dependency-in-src]; only `src/cli/eval_callers.ts` imports `src/evals`, with one
  listed exception (`adapters/eval_models` may import `src/evals/ports.ts`, the ports it
  implements) [evals-only-from-eval-cli]; `src/voice_loop` (the transport client, robot caller
  and latency harness behind `pnpm voice:loop`, added 2026-11-21) imports no project file outside
  itself and is imported only by itself and `src/cli/voice_loop.ts`: it reaches the brain over
  HTTP as a transport does, holds its own copy of the wire contract, and may use `zod` only
  [voice-loop-isolated]; no file under `src/` imports a project file outside
  `src/` [import-leaves-src]. `receptionist` has no layer rule of its own: it imports `tools`,
  `services` (for example pending actions) and `domain` (safety, confirmation).
- Closure rules, through any chain of imports: nothing reachable from a public root
  (`receptionist`, `tools/public`, `http/brain`, `http/site`, `simulator`, and any `cli` file that imports one
  of them, such as the brain server) reaches `owner`, `tools/owner` or `services/owner`
  [no-owner-from-public] or `http/admin` [public-no-admin]; no file's import closure holds both a
  file in a public folder and a file in an owner folder, whoever imports them (`src/index.ts`, a
  command that reaches the brain app through a helper); the files are taken as strongly
  connected components, so an import cycle cannot hide the meeting point, and the component
  where the two worlds first meet is reported at its first file with a chain to each; owner
  files are exempt from `one-world-per-closure` (invariant 1 forbids the public world reaching
  owner code, not the reverse) [one-world-per-closure]; inside the public closure no `vm`,
  `worker_threads`, `child_process`, `module`, `cluster`, `inspector`, `repl`, `wasi` or
  `node:test`, no `eval`, `Function`, `.constructor` or `process.dlopen`, also when taken out of
  an object by destructuring or a named import, and none of the shared table's words anywhere in
  esbuild's printed output of the file: `eval`, `Function`, `createRequire`, `getBuiltinModule`,
  `dlopen`, `_linkedBinding`, `_load`, `_resolveFilename`, `_compile`, `binding` (as a property
  name: after `.` or `?.`, a key in an object literal or pattern, or a string that is exactly the
  word; and anywhere in a file that names `process`), `constructor` (except a class's own constructor declaration), `require`
  (except a literal `require("x")` or `require.resolve("x")` esbuild recorded) and `import.meta`
  (except reading `url`, `dirname` or `filename`), whether in code, a string or a regular
  expression: a string or pattern that holds such a word is refused on purpose, and must be
  moved out of the public closure or rewritten, and a file in a public folder is never told to
  ask for an exception, since none may be granted there [public-no-code-loading]. Two rulings narrow that
  scan: the exact read `.constructor.name` is not a finding (it reads a string; any other
  `constructor` in the same expression still is), and `PRINTED_SCAN_EXCEPTIONS` in `rules.ts`
  names exceptions, each one file and one word with its reason (today `src/cli/eval_live.ts` and
  `eval`, the command's own name in its messages). An exception applies only where the lexer read
  the file itself with certainty, whose token scan still refuses a real use of the word; where it
  could not, the entry is reported as not applied and the finding stands; an entry whose word the
  printed scan no longer finds in its file in the public closure is stale, and so is an entry
  whose file is gone when the checked root is the checker's own repository; an entry naming a
  file outside `src/` or in a public folder is refused [printed-scan-exception]; nothing reachable from
  `src/evals` reaches owner code [evals-no-owner]. A finding names the shortest chain; a chain longer than 12
  files is printed as its ends and its length.
- Fail closed: every specifier is resolved as Node, TypeScript `NodeNext` and `tsx` resolve it
  (a superset where they differ) [unresolved]; every source file up to 2 MB must be readable and
  parse [unparseable]; every folder under `src/` must be searchable and every entry a file, a
  folder or a symlink to one, never a pipe, socket or device [uninspectable]; `import()`,
  `require` and `import.meta.resolve` must name a literal, and `createRequire` and
  `process.getBuiltinModule` are refused under `src/` [non-literal-load]; a bare specifier must
  be a package declared in `package.json` with a registry range, pinned in `pnpm-lock.yaml` to a
  registry tarball, unpatched and installed at `node_modules/<name>` with the locked version, and
  no `link:` or `file:` dependency and no link in `node_modules` may point into the project
  [package-untrusted]; every file under `src/` is a source type, JSON, or SQL under
  `db/migrations` [src-file-type]; the project is TypeScript modules only, so the only source
  extension under `src/` is `.ts` (declarations `.d.ts` included) and a `.cjs`, `.cts`, `.mjs`,
  `.mts`, `.js`, `.jsx` or `.tsx` file there is refused (it is still read, so the other rules
  report what it does too); the folders the layout table names (the top level of `src/`,
  `http/` and `tools/`) hold only its entries, in their own letter case, and nowhere under `src/`
  is there a symlink or a `node_modules`, `package.json`, `.npmrc`, `.pnpmfile.cjs`,
  `pnpm-workspace.yaml` or `tsconfig` in any letter case [src-layout]; deeper folders are not in
  the table and are free; an empty or missing `src/` is an error [no-source]; outside
  `src/evals` and its command no string literal names the `evals/` data folder, a bare `"evals"`
  counting only as a path argument [evals-data-only-in-evals].

Trusted packages are leaves of the graph: their own code is not walked. The limit of the static
check, as the 2026-11-16 review registered it: a code-loading word is caught only when it appears
whole in esbuild's printed text (folded chains of string literals, templates without
substitutions, enum constants, decoded escapes) or as a literal computed name the lexer reads. Not
caught: a name assembled at run time, including from constants esbuild does not fold (template
substitutions, `String.raw`, variables, `.join`, `.slice`, `fromCharCode`); values reached by
reflection that lists properties without naming them; run-time registries, process flags, loader
hooks, and packages changed after install. D-030's run-time control (the public registry check in
`createCallSession` and `buildBrainApp`) exists for exactly that.

## Turn lifecycle (cascaded transport or simulator)

1. Transport delivers a caller turn: text, optional recognition confidence, or DTMF digits.
2. `domain/safety` redacts card-like numbers, then screens for emergency language. In a speech turn
   the screen runs before any database access, so a database outage does not silence it. A hit speaks
   the configured emergency script at once, raises an urgent task, and offers a person. The model is
   not consulted for the script. (Task 13b; its re-review was not approved, see
   `docs/limitations.md`: caller input after the transport ended is dropped unscreened, R13B-9.)
3. The dialogue loop sends history, the system prompt built from `config/business/`, and
   the public tool definitions to the LLM adapter (streaming). Each model sentence is held until the
   next piece of the reply shows what follows (`src/receptionist/lookahead.ts`): more text releases
   it, a tool call drops it, so the one sentence just before a tool call is never spoken or stored.
   An earlier sentence in the same reply is still spoken.
4. Tool calls are validated (zod), scope-checked, deduplicated by `(call_id, tool_call_id)`,
   executed by services, and audited. A tool on a committable harm tier (2 or 3,
   `COMMITTABLE_TIERS` in `src/tools/registry.ts`) proposes: it stores a pending action and
   the server speaks the read-back from the stored action and the turn ends on it; it does not commit.
   Tool results can carry `speak` text, words the server itself speaks (`ToolResult.speak`).
5. Before any text is spoken, the spoken-claims guard rejects money amounts and
   percentages that no tool returned in this call. The guard filters wording; it does not
   understand meaning (L-04).
6. The transport reports what was actually spoken; an interruption truncates the stored
   assistant turn to the words the caller heard.
7. On hang-up or failure the session is finalized: everything captured is persisted,
   unverified details are flagged, and a follow-up task exists if the caller's need is open.

A speech-to-speech transport (model speaks directly) can use steps 4 and 7 unchanged, but
steps 2, 5 and 6 become weaker; see the voice-stack decision.

## Confirm-before-commit protocol

*Updated 2026-11-13 for wave 2 (`k1/kernel`, simulation only; the earlier text, in which the
model called a `confirm_action` tool, no longer describes the code).* Tools on a committable
tier (save contact details, book, reschedule or cancel an appointment, hold a product) create a
*pending action*; at most one action is pending per call. The server speaks the read-back
itself, from the stored action, and the transport must report what was actually spoken
(`/spoken`). The model has no confirm tool. A commit happens only (a) when the caller's reply
to the awaited, reported-heard read-back is checked by code (`src/receptionist/reply_check.ts`:
a plain-list match, or a judge model whose "agreed" stands only under an allow-list of words,
`src/domain/confirmation/reply.ts`), or (b) when the caller presses exactly 1 on the keypad for
that read-back (`src/receptionist/keypad_flow.ts`). An unclear reply is asked again and then
goes to the keypad; a failed judgement goes to the keypad at once. Confirmation and commit run
in one transaction under the call lock (`src/services/action_commit.ts`). A call that ends
with something still pending commits nothing: every end path closes the action and raises a
follow-up task or stores caller details unverified (`src/services/action_settle.ts`). Both
paths are audited. Unclear replies go to the keypad after `limits.unclear_replies_before_keypad` (2);
a pending action expires after `limits.pending_action_ttl_seconds` (180). The judge model has never run
against a real model, and both model adapters still send a `temperature` field the provider's
reference is documented to refuse (CORE-1; the D-025 fix is not on this branch). Wave 2 is not closed
(D-022): a proposal made after `/end` can stay pending (W2-1; task 15). What this does not yet cover is
in `docs/limitations.md`.

## Failure policy

| Failure | Behaviour |
|---|---|
| LLM error or timeout | One retry (only when the failed attempt had streamed no text), then deterministic fallback mode: apologise, collect name and callback number (speech or keypad), create a callback task |
| Reply judge fails (timeout, error, unusable answer, or the per-call model-request cap is reached) | The reply counts as unclear and the caller is sent to the keypad; no commit |
| Call caps | A call that starts when 20 calls from its stored number, or 500 calls in all, began in the previous 24 hours, or whose cap check fails for a reason other than an outage, gets code-spoken lines and no model. Withheld caller IDs count toward the shared total (SEC-2) |
| Tool or service error | The model is told the action failed; it may not claim success; a callback task is raised |
| Database unavailable | Captured details go to the append-only spool file; caller is promised a callback; `spool:replay` imports later, idempotently. A database error that is not an outage, during the greeting, ends the same way (spool reason `greeting_failed`); on a later turn it is not handled this way (the turn fails and the session stays live). Replay has known losses, not fixed on this branch (R13B-1, R13B-3) |
| Transfer target missing or not answering | Callback capture, then voicemail if the transport supports it |
| Speech provider failure | Transport-level fallback (carrier voicemail or forward to the cell); defined per transport in K2 (not built) |
| Caller silent | Two re-prompts, then a polite close and a task if anything was captured |

## Data model (Phase 1)

```mermaid
erDiagram
  contacts ||--o{ job_sites : has
  contacts ||--o{ leads : raises
  contacts ||--o{ appointments : books
  contacts ||--o{ tasks : about
  calls ||--o{ call_turns : contains
  calls ||--o{ tool_invocations : ran
  calls ||--o{ consent_records : captured
  calls ||--o{ leads : produced
  calls ||--o{ pending_actions : proposed
  leads ||--o{ appointments : schedules
  products ||--o{ product_requests : requested
  contacts ||--o{ product_requests : makes
  negotiation_policies ||--o{ negotiation_events : governs
  calls ||--o{ outbound_messages : requested
```

| Table | Purpose | Notable constraints |
|---|---|---|
| `contacts` | People and how to reach them, with per-field verified timestamps | unique `phone_e164` when present |
| `job_sites` | Addresses tied to a contact | — |
| `calls` | One row per call: parties, timing, end reason, AI-disclosure time, recording consent, simulated flag | unique `(provider, provider_call_id)` |
| `call_turns` | Redacted transcript with sequence, interruption and confidence | unique `(call_id, seq)` |
| `leads` | Construction, product or general inquiries with a validated status | status transitions enforced in `domain/lead` |
| `appointments` | Booked time on a resource | exclusion constraint: no overlapping `booked` rows per resource |
| `tasks` | Callbacks, estimate requests, urgent items, reviews | status enum |
| `products` | Authoritative catalog: price in minor units, currency, quantity, active flag | unique `sku` |
| `product_requests` | Holds, quotes and order inquiries awaiting the owner | — |
| `negotiation_policies` | Versioned, owner-approved rules; at most one `active` | partial unique index on `active` |
| `negotiation_events` | Every offer, decision and concession with the policy version | append-only |
| `pending_actions` | Read-back awaiting confirmation | expires; single use |
| `tool_invocations` | Idempotency and audit of every tool call | unique `(call_id, tool_call_id)` |
| `consent_records` | AI disclosure, recording, messaging consent with wording version | — |
| `outbound_messages` | Outbox; nothing is sent without approval and a provider | unique idempotency key |
| `audit_events` | Append-only trail of sensitive actions | trigger rejects UPDATE and DELETE |

Later phases add companies, opportunities, jobs, quotes, orders, fulfilment, roles, import and
export (the phase numbers changed with D-016 and D-029; see `docs/limitations.md`, "Not built"). Every table
above is designed to survive that expansion unchanged.

## Environments

| Environment | Telephony | Data | Status |
|---|---|---|---|
| Local | Simulated transport, scripted or live LLM | PGlite or local Postgres, seeded records flagged `is_seeded` | built in this slice |
| Staging | A new test number, never the client's | Separate database | blocked on accounts |
| Production | Client's number via forwarding or port | Managed Postgres with backups | not started |

## 2026-11-22: agents, and what is on main

The product is a model-led receptionist plus owner-side agents. Code owns facts, prices,
and authority. The roster is `src/domain/agents/roster.ts`: the receptionist, follow-up,
scheduling, and the owner assistant (the Hermes role). The owner assistant is the custom
computer-use desk in `src/services/computer_use/`, not Nous Research's Hermes Agent
(D-080). A session has an allow-list. Tier 2 actions wait for a person on the inspection
desk. The kill switch drops every session. The companion does not get a database handle.

Caller ID is not authority for listing, moving, or cancelling an appointment (D-081).
Card digits are joined across the call before they can reach a model (D-082). A local
OpenAI-compatible model and an ElevenLabs voice adapter sit behind the existing ports
(D-084). Production startup does not migrate (D-083). The container is `Dockerfile`.
Nothing here has taken a real call.
