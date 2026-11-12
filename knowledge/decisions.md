# Decisions (append-only)

Newer entries supersede older ones by a new entry, never by editing.

## 2026-11-12

- **D-001 ICM workspace with the product-app method's nine stages.** Rejected: ad-hoc repo.
- **D-002 Modular monolith in strict TypeScript, PostgreSQL, Drizzle, Fastify, zod, Vitest,
  Biome, pnpm.** Reasons and rejected options in `docs/architecture.md`.
- **D-003 PGlite as the default local and test database; real Postgres when `DATABASE_URL`
  is set.** A fresh clone runs the full suite with no service. Rejected: Docker-only tests.
- **D-004 The brain speaks text behind one transport seam.** `docs/decisions/0001-voice-stack.md`.
  Rejected as primary: managed platform dashboards; pure speech-to-speech.
- **D-005 Voice vendor not chosen.** Candidates and bake-off protocol in ADR 0001; needs
  accounts, which need Bobby's approval.
- **D-006 Negotiation ships disabled.** It activates only with one owner-approved policy
  version in `negotiation_policies`.
- **D-007 Audio recording off by default; AI disclosure in every greeting; every call
  treated as all-party consent** until the jurisdiction is known (Q-18 to Q-20).
- **D-008 No client fact is invented.** `config/business/business.yaml` ships empty of
  facts; unknown topics are answered as unknown with a follow-up task.
- **D-009 Confirmation authority is server-side ordering plus keypad on low confidence;**
  whether the caller meant "yes" by voice is the model's bounded judgment.
- **D-010 Node 26 is the minimum runtime** (built-in `Temporal` for timezone math).
- **D-011 The main session commits each wave with explicit files; implementing agents do
  not commit** (parallel agents share one working tree).
- **D-012 Only Bobby creates login credentials (his instruction, 2026-11-12).** The
  inspection UI moves from an `ADMIN_PASSWORD` environment variable with a fixed username
  to credentials he sets through an interactive command, stored as a salted hash. Agents
  never create or submit them. Supersedes the throwaway-password real-socket checks done
  earlier in this session.
