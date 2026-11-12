#!/usr/bin/env python3
"""Mutation runner for the Phase 1a verification. Run from the clone root:
    python3 -I mutate.py <clone_dir> [ids...]
Each mutation replaces one exact snippet (first occurrence), runs the named tests,
records whether they FAILED (caught) or PASSED (survived), then restores the file
with `git checkout -- <file>`. Never run in the main repository."""
import json, subprocess, sys, time

E2E = "tests/e2e/fixtures.test.ts"
M = [
 ("M01 R-05 drop caller-turn-after-read-back check", "src/domain/confirmation/can_confirm.ts",
  "if (!(ctx.latest_caller_seq > action.issued_after_caller_seq)) {", "if (false) {",
  ["tests/unit/confirmation", "tests/integration/services/pending_actions.test.ts", "tests/integration/tools/public_tools.test.ts"]),
 ("M02 R-05 drop status (single-use) check in canConfirm", "src/domain/confirmation/can_confirm.ts",
  'if (action.status !== "proposed") {', "if (false) {",
  ["tests/unit/confirmation"]),
 ("M03 R-05 drop status guard on the confirm UPDATE (race)", "src/services/pending_actions.ts",
  "eq(pendingActions.status, \"proposed\"),\n\t\t\t\t),\n\t\t\t)\n\t\t\t.returning({ id: pendingActions.id });",
  "),\n\t\t\t)\n\t\t\t.returning({ id: pendingActions.id });",
  ["tests/integration/services/pending_actions.test.ts", "tests/integration/tools/public_tools.test.ts"]),
 ("M04 R-05 confirmation not scoped to the call", "src/services/pending_actions.ts",
  "and(eq(pendingActions.id, action_id), eq(pendingActions.callId, call_id)),", "eq(pendingActions.id, action_id),",
  ["tests/integration/services/pending_actions.test.ts", "tests/integration/tools/public_tools.test.ts", "tests/security"]),
 ("M05 R-05 expiry boundary < to <=", "src/domain/confirmation/can_confirm.ts",
  "if (!(ctx.now.getTime() < action.expires_at.getTime())) {", "if (!(ctx.now.getTime() <= action.expires_at.getTime())) {",
  ["tests/unit/confirmation", "tests/integration/services/pending_actions.test.ts"]),
 ("M06 R-05 model may confirm when keypad is required", "src/domain/confirmation/can_confirm.ts",
  "if (action.requires_dtmf) {", "if (false) {",
  ["tests/unit/confirmation", "tests/integration/tools/public_tools.test.ts"]),
 ("M07 R-08 remove DB exclusion constraint", "src/db/migrations/0001_constraints_and_triggers.sql",
  "WHERE (\"status\" = 'booked');", "WHERE (false);",
  ["tests/integration/db", "tests/integration/services/booking.test.ts"]),
 ("M08 R-08 reschedule/cancel ownership ignores caller ID", "src/services/appointment_changes.ts",
  "eq(contacts.phoneE164, from_e164),", "isNotNull(contacts.phoneE164),",
  ["tests/integration/services/booking.test.ts", "tests/integration/tools/public_tools.test.ts", "tests/security"]),
 ("M09 R-16 get_my_appointments ignores caller ID (2nd occurrence)", "src/services/appointment_changes.ts",
  "@2@eq(contacts.phoneE164, from_e164),", "isNotNull(contacts.phoneE164),",
  ["tests/integration/services/booking.test.ts", "tests/integration/tools/public_tools.test.ts", "tests/security"]),
 ("M10 R-10 accept one cent below floor after rounds", "src/domain/pricing/evaluate_offer.ts",
  "return offer >= terms.floor_cents", "return offer >= terms.floor_cents - 1",
  ["tests/unit/pricing", "tests/integration/services/catalog_negotiation.test.ts"]),
 ("M11 R-10 unapproved active policy accepted", "src/services/negotiation.ts",
  "else if (row.approvedAt === null || row.approvedBy === null)", "else if (false)",
  ["tests/integration/services/catalog_negotiation.test.ts", "tests/integration/tools/public_tools.test.ts"]),
 ("M12 R-10 last-round counter equals the floor (floor returned)", "src/domain/pricing/evaluate_offer.ts",
  "return target - mulDivFloor(target - floor, round, rounds);", "return target - mulDivFloor(target - floor, round + 1, rounds);",
  ["tests/unit/pricing", "tests/integration/services/catalog_negotiation.test.ts"]),
 ("M13 R-10 negotiation not stopped after a person was requested", "src/domain/pricing/evaluate_offer.ts",
  "if (input.caller_asked_for_human) {", "if (false) {",
  ["tests/unit/pricing", "tests/integration/tools/public_tools.test.ts"]),
 ("M14 R-11a every sentence counts as attributed", "src/domain/safety/spoken_claims_guard.ts",
  "return CALLER_ATTRIBUTION_PATTERNS.some(", "return true || CALLER_ATTRIBUTION_PATTERNS.some(",
  ["tests/unit/safety", "tests/integration/tools/say_self_consistency.test.ts"]),
 ("M15 R-11a caller amounts become tool-backed", "src/domain/safety/fact_ledger.ts",
  "this.callerCents.add(Math.abs(claim.amount_cents));", "this.cents.add(Math.abs(claim.amount_cents));",
  ["tests/unit/safety"]),
 ("M16 R-11 guard disabled in the dialogue loop", "src/receptionist/dialogue_loop.ts",
  "const verdict = guardSpokenClaims(sentence, core.ledger);", "const verdict = { ok: true as const } as ReturnType<typeof guardSpokenClaims>;",
  ["tests/unit/receptionist"]),
 ("M17 R-11 percentages never checked", "src/domain/safety/spoken_claims_guard.ts",
  "if (bps !== null && ledger.hasBps(bps)) continue;", "continue;",
  ["tests/unit/safety"]),
 ("M18 R-13 no LLM retry", "src/receptionist/dialogue_loop.ts",
  "if (!attempt.ok && attempt.text === \"\")\n\t\t\tattempt = yield* streamOnce(core, turn);", "",
  ["tests/unit/receptionist"]),
 ("M19 R-13 spool replay ignores the imported marker", "src/services/spool_replay.ts",
  "if (await alreadyImported(deps, record.spool_id)) {", "if (false) {",
  ["tests/integration/cli/spool_replay.test.ts", "tests/unit/adapters/spool"]),
 ("M20 R-15 caller speech not redacted at the session boundary", "src/receptionist/input_handlers.ts",
  "input.kind === \"speech\" ? redactCardNumbers(input.text) : undefined;", "input.kind === \"speech\" ? { text: input.text, redactions: 0 } : undefined;",
  ["tests/unit/receptionist"]),
 ("M21 R-15 Luhn check inverted", "src/domain/safety/redact_card_numbers.ts",
  "return digits.length > 0 && sum % 10 === 0;", "return digits.length > 0 && sum % 10 === 1;",
  ["tests/unit/safety"]),
 ("M22 R-15 model consulted after the emergency script", "src/receptionist/input_handlers.ts",
  "core.history.addEvent(EVENTS.emergency_delivered);\n\t\treturn;", "core.history.addEvent(EVENTS.emergency_delivered);",
  ["tests/unit/receptionist"]),
 ("M23 R-15 emergency screen ignored", "src/receptionist/input_handlers.ts",
  "const isFirstEmergency = screen.is_emergency && !core.emergencyDelivered;", "const isFirstEmergency = false && screen.is_emergency && !core.emergencyDelivered;",
  ["tests/unit/receptionist"]),
 ("M24 R-16 brain API accepts any request", "src/http/brain/app.ts",
  "if (given !== undefined && sameSecret(given, token)) return;", "return;",
  ["tests/integration/http/brain_security.test.ts"]),
 ("M25 R-16 registry accepts a tool of another scope", "src/tools/registry.ts",
  "if (definition.scope !== scope) {", "if (false) {",
  ["tests/integration/tools/registry.test.ts", "tests/security"]),
 ("M26 R-17 idempotency claim ignored", "src/tools/registry.ts",
  "if (!claim.claimed) {", "if (false) {",
  ["tests/integration/tools/registry.test.ts"]),
 ("M27 R-04 audit_events UPDATE/DELETE trigger moved off the table", "src/db/migrations/0001_constraints_and_triggers.sql",
  "BEFORE UPDATE OR DELETE ON \"audit_events\"", "BEFORE DELETE ON \"outbound_messages\"",
  ["tests/integration/db"]),
 ("M28 LLM adapter: 429 mapped to unavailable", "src/adapters/llm/anthropic.ts",
  "if (status === 429) return \"rate_limit\";", "if (status === 429) return \"unavailable\";",
  ["tests/contract/llm"]),
 ("M29 LLM adapter: 5xx mapped to invalid_response", "src/adapters/llm/anthropic.ts",
  "if (status >= 500) return \"unavailable\";", "if (status >= 500) return \"invalid_response\";",
  ["tests/contract/llm"]),
 ("M30 LLM adapter: timeout mapped to unavailable", "src/adapters/llm/anthropic.ts",
  "return new LlmError(\"timeout\", \"model call timed out\", { cause: error });", "return new LlmError(\"unavailable\", \"model call timed out\", { cause: error });",
  ["tests/contract/llm"]),
 ("M31 R-14 interrupted marker dropped", "src/receptionist/history.ts",
  "const marker = was_interrupted ? ` ${INTERRUPTED_MARKER}` : \"\";", "const marker = \"\";",
  ["tests/unit/receptionist"]),
 ("M32 R-02 greeting without AI disclosure", "src/receptionist/greeting.ts",
  "@DISCLOSURE@", "",
  ["tests/unit/receptionist"]),
]

def main():
    clone = sys.argv[1]
    only = set(sys.argv[2:])
    results = []
    for mid, path, find, repl, tests in M:
        key = mid.split()[0]
        if only and key not in only:
            continue
        full = f"{clone}/{path}"
        src = open(full).read()
        if find == "@DISCLOSURE@":
            results.append({"id": mid, "status": "SKIPPED (manual)"}); continue
        nth = 1
        if find.startswith("@2@"):
            nth, find = 2, find[3:]
        idx = -1
        for _ in range(nth):
            idx = src.find(find, idx + 1)
        if idx < 0:
            results.append({"id": mid, "status": "NOT APPLIED (snippet not found)"}); print(mid, "NOT APPLIED", flush=True); continue
        open(full, "w").write(src[:idx] + repl + src[idx + len(find):])
        t0 = time.time()
        try:
            p = subprocess.run(["pnpm", "exec", "vitest", "run", *tests], cwd=clone, stdin=subprocess.DEVNULL,
                               capture_output=True, text=True, timeout=900)
            out = p.stdout + p.stderr
            failed = [l.strip() for l in out.splitlines() if l.strip().startswith(("×", "FAIL"))][:6]
            summary = [l.strip() for l in out.splitlines() if "Tests " in l][-1:]
            status = "CAUGHT" if p.returncode != 0 else "SURVIVED"
        except subprocess.TimeoutExpired:
            status, failed, summary = "TIMEOUT", [], []
        finally:
            subprocess.run(["git", "checkout", "--", path], cwd=clone)
        r = {"id": mid, "file": path, "tests": tests, "status": status, "summary": summary, "failed": failed, "secs": round(time.time() - t0)}
        results.append(r)
        print(json.dumps(r), flush=True)
    json.dump(results, open(f"{clone}/../mutation_results.json", "w"), indent=1)

main()
