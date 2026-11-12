#!/usr/bin/env python3
"""Mutation runner for the Phase 1a verification. Run from the clone root:
    python3 -I mutate.py <clone_dir> [ids...]
Each mutation replaces one exact snippet (first occurrence), runs the named tests,
records whether they FAILED (caught) or PASSED (survived), then restores the file
with `git checkout -- <file>`. Never run in the main repository."""
import json, subprocess, sys, time

E2E = "tests/e2e/fixtures.test.ts"
M = [("N01 identity: a line holding the number only as 'stated' still resolves as the call's contact", 'src/services/contacts.ts', 'return line?.phoneOwnership === "caller_id" ? line : undefined;', 'return line;', ['tests/regression', 'tests/security', 'tests/integration/services/contacts_intake.test.ts', 'tests/integration/services/booking.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N02 identity: stated phone owned by another contact is taken over', 'src/services/contacts.ts', 'return { set: asRaw, duplicateOf: { contact: owner, match: "phone" } };', 'return { set: take, duplicateOf: { contact: owner, match: "phone" } };', ['tests/regression', 'tests/security', 'tests/integration/services/contacts_intake.test.ts', 'tests/integration/services/booking.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N03 identity: self-service ignores phone ownership', 'src/services/appointment_changes.ts', 'eq(contacts.phoneOwnership, "caller_id"),', '', ['tests/regression', 'tests/security', 'tests/integration/services/contacts_intake.test.ts', 'tests/integration/services/booking.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N04 caller-ID: anonymous sentinel kept', 'src/services/caller_id.ts', '!ANONYMOUS_SENTINELS.has(value) &&', '', ['tests/regression', 'tests/security', 'tests/integration/services/contacts_intake.test.ts', 'tests/integration/services/booking.test.ts', 'tests/integration/tools/public_tools.test.ts', 'tests/unit']),
 ('N05 caller-ID: E.164 form check dropped', 'src/services/caller_id.ts', 'E164_FORM.test(value) &&', '', ['tests/regression', 'tests/security', 'tests/integration/services/contacts_intake.test.ts', 'tests/integration/services/booking.test.ts', 'tests/integration/tools/public_tools.test.ts', 'tests/unit']),
 ('N06 caller-ID: session uses the raw transport value', 'src/receptionist/session_core.ts', 'this.callerId = callerIdOrNull(params.from_e164);', 'this.callerId = params.from_e164 ?? null;', ['tests/regression', 'tests/security', 'tests/integration/services/contacts_intake.test.ts', 'tests/integration/services/booking.test.ts', 'tests/integration/tools/public_tools.test.ts', 'tests/unit/receptionist']),
 ('N07 tool-argument redaction removed', 'src/tools/registry.ts', 'const redacted = redactDeepCounting(rawArgs ?? {});', 'const redacted = { value: rawArgs ?? {}, redactions: 0 };', ['tests/unit/receptionist', 'tests/regression', 'tests/integration/tools/registry.test.ts', 'tests/security']),
 ('N08 cross-turn redaction removed', 'src/receptionist/input_handlers.ts', 'const found = detectCrossTurnCard(previous.text, current);', 'const found = { previous: previous.text, current, redactions: 0 };', ['tests/unit/receptionist', 'tests/regression', 'tests/integration/tools/registry.test.ts', 'tests/security']),
 ('N09 keypad card path removed', 'src/receptionist/input_handlers.ts', 'if (recorded.card_removed) {', 'if (false) {', ['tests/unit/receptionist', 'tests/regression', 'tests/integration/tools/registry.test.ts', 'tests/security']),
 ('N10 bare-number rule removed', 'src/domain/safety/spoken_claims_guard.ts', 'for (const bare of findBareNumberClaims(sentence, claims)) {', 'for (const bare of [] as ReturnType<typeof findBareNumberClaims>) {', ['tests/unit/safety', 'tests/regression/safety_held_out.test.ts', 'tests/integration/tools/say_self_consistency.test.ts', 'tests/e2e/fixtures.test.ts']),
 ('N11 attribution window widened 3 -> 30', 'src/domain/safety/spoken_claims_guard.ts', 'export const ATTRIBUTION_WINDOW_TOKENS = 3;', 'export const ATTRIBUTION_WINDOW_TOKENS = 30;', ['tests/unit/safety', 'tests/regression/safety_held_out.test.ts', 'tests/integration/tools/say_self_consistency.test.ts']),
 ('N12 commitment phrases ignored', 'src/domain/safety/spoken_claims_guard.ts', 'const committed = sentenceStatesCommitment(sentence);', 'const committed = false;', ['tests/unit/safety', 'tests/regression/safety_held_out.test.ts', 'tests/integration/tools/say_self_consistency.test.ts']),
 ('N13 caller amount may be used twice', 'src/domain/safety/spoken_claims_guard.ts', 'if (committed || used > 0 ||', 'if (committed ||', ['tests/unit/safety', 'tests/regression/safety_held_out.test.ts', 'tests/integration/tools/say_self_consistency.test.ts']),
 ('N14 accept threshold target -> floor', 'src/domain/pricing/evaluate_offer.ts', 'if (offer >= terms.target_cents) {', 'if (offer >= terms.floor_cents) {', ['tests/unit/pricing', 'tests/integration/services/catalog_negotiation.test.ts', 'tests/regression/negotiation_floor_probe.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N15 ladder steps toward the floor', 'src/domain/pricing/evaluate_offer.ts', 'const ask = askForRound(terms.list_cents, terms.target_cents, round, rounds);', 'const ask = askForRound(terms.list_cents, terms.floor_cents, round, rounds);', ['tests/unit/pricing', 'tests/integration/services/catalog_negotiation.test.ts', 'tests/regression/negotiation_floor_probe.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N16 evaluation cap disabled', 'src/domain/pricing/evaluate_offer.ts', 'input.prior_evaluations >= rounds + EVALUATION_CAP_EXTRA', 'input.prior_evaluations >= rounds + EVALUATION_CAP_EXTRA + 1000', ['tests/unit/pricing', 'tests/integration/services/catalog_negotiation.test.ts', 'tests/regression/negotiation_floor_probe.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N17 hard below-floor assertion removed (with target_below_floor escalation removed)', 'src/domain/pricing/evaluate_offer.ts', 'if (terms.target_below_floor) return escalate(["owner_review_required"]);', '', ['tests/unit/pricing', 'tests/integration/services/catalog_negotiation.test.ts', 'tests/regression/negotiation_floor_probe.test.ts', 'tests/integration/tools/public_tools.test.ts']),
 ('N18 read-back-spoken gate removed', 'src/domain/confirmation/can_confirm.ts', 'if (action.read_back_spoken !== true) {', 'if (false) {', ['tests/unit/confirmation', 'tests/integration/services/pending_actions.test.ts', 'tests/unit/receptionist', 'tests/integration/http/brain_remediation.test.ts']),
 ('N19 any spoken text counts as the read-back', 'src/services/pending_actions.ts', 'return ` ${normalizeSpokenText(spoken)} `.includes(` ${needle} `);', 'return true;', ['tests/unit/confirmation', 'tests/integration/services/pending_actions.test.ts', 'tests/unit/receptionist', 'tests/integration/http/brain_remediation.test.ts']),
 ('N20 caller-turn ordering point not moved on spoken', 'src/services/pending_actions.ts', 'issuedAfterCallerSeq: Math.max(row.issuedAfterCallerSeq, callerSeq),', 'issuedAfterCallerSeq: row.issuedAfterCallerSeq,', ['tests/unit/confirmation', 'tests/integration/services/pending_actions.test.ts', 'tests/unit/receptionist', 'tests/integration/http/brain_remediation.test.ts']),
 ('N21 model-call cap off by one', 'src/receptionist/dialogue_loop.ts', 'core.modelCalls >= core.services.config.limits.max_model_calls_per_call', 'core.modelCalls > core.services.config.limits.max_model_calls_per_call', ['tests/unit/receptionist', 'tests/e2e/fixtures.test.ts']),
 ('N22 tool-call cap off by one', 'src/receptionist/dialogue_loop.ts', 'if (core.toolCalls >= limits.max_tool_calls_per_call)', 'if (core.toolCalls > limits.max_tool_calls_per_call)', ['tests/unit/receptionist', 'tests/e2e/fixtures.test.ts']),
 ('N23 retention keeps tool_invocations.args', 'src/services/retention.ts', '.set({ args: {}, result: { deleted: true } })', '.set({ result: { deleted: true } })', ['tests/integration/services/retention_full_scan.test.ts', 'tests/integration/cli/contact_delete.test.ts', 'tests/integration/services/catalog_negotiation.test.ts']),
 ('N24 negotiation_events stores caller free-text conditions', 'src/services/negotiation.ts', 'claimed_conditions: claimed.filter((id) => known.conditions.has(id)),', 'claimed_conditions: claimed,', ['tests/integration/services/retention_full_scan.test.ts', 'tests/integration/cli/contact_delete.test.ts', 'tests/integration/services/catalog_negotiation.test.ts']),
 ('N25 login: username not checked', 'src/http/admin/login_store.ts', 'return userOk && hashOk;', 'return hashOk;', ['tests/unit/http', 'tests/integration/http/admin_auth.test.ts']),
 ('N26 login: permission check removed', 'src/http/admin/login_store.ts', 'if ((stat.mode & 0o077) !== 0)', 'if (false)', ['tests/unit/http', 'tests/integration/http/admin_auth.test.ts']),
 ('N27 login: scrypt N bound removed', 'src/http/admin/login_store.ts', 'N: z.number().int().min(MIN_N).max(MAX_N),', 'N: z.number().int().min(MIN_N).max(2 ** 40),', ['tests/unit/http', 'tests/integration/http/admin_auth.test.ts'])]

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
    json.dump(results, open(f"{clone}/../mutation_results_r2.json", "w"), indent=1)

main()
