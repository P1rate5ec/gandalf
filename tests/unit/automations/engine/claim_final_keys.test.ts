import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	faultsOf,
	keyOfCandidate,
	OWNER_ALERT,
	ownerTasksOf,
	PHONE_B,
	planOf,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	event,
	hours,
	type Obj,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * Review round 3 (the last round), rulings 6 and 10 of 2026-11-21 (findings CLM-18 and
 * CLM-23) and the mutation gaps M10 and M11: contract C8 as amended.
 *
 * Ruling 6 (CLM-18). The owner alert's task for a plan decided before C6 has bound the
 * fresh candidate to the row, and for row_mismatch itself, names no subject and is keyed
 * `claim:owner_alert:row:<row id>`: the candidate's subject is not known to be this row's
 * until C6 has passed. address_changed keeps its subject (the key binds it). A dead
 * letter keeps the emergency's key (as round 2 pinned it).
 * Ruling 10 (CLM-23). An id that is digits only is not a safe id in a task or a key: it
 * is null, and the key falls back (subject, then row, then the key's id, then unknown).
 *
 * Wrong implementations these cases kill:
 *   K1 the round-2 aboutOf: the candidate's subject named before C6 (the CLM-18
 *      reproduction: another emergency's subject on a row_mismatch);
 *   K2 the subject nulled for address_changed too, or for every alert task;
 *   K3 the dead letter re-keyed by the row (two keys for one emergency);
 *   K4 safeId as it was: a digits-only id (a phone number) in a task or its key;
 *   M10 the key's id never read for the fallback (two emergencies both `unknown`);
 *   M11 a row behind one accessor not read field by field (no trigger, no row, no
 *       urgency in its task).
 */

const TRIGGER = "missed_call";
const PHONE_ID = "12025550123";
const plan = (claim: ClaimObj) => planOf(planClaim, claim);
const subjectOf = (claim: ClaimObj): Obj =>
	at(claim.facts.candidate, "subject");

/** Re-keys the row to its (changed) candidate, so C6 still binds them. */
function rekey(claim: ClaimObj): ClaimObj {
	claim.row.idempotency_key = keyOfCandidate(
		claim.row.trigger_id,
		claim.facts.candidate,
	);
	claim.facts.history = [];
	return claim;
}

describe("C8 (ruling 6, CLM-18): before C6 binds the candidate, the alert's task names no subject", () => {
	const ROW_KEY = "claim:owner_alert:row:row-1";
	/* Kills K1. */
	it.each([
		[
			"row_mismatch: the fresh candidate is another emergency's (the CLM-18 reproduction)",
			(c: ClaimObj) => {
				subjectOf(c).id = OTHER_SUBJECT_ID;
			},
			"row_mismatch",
		],
		[
			"row_mismatch: the row names another contact",
			(c: ClaimObj) => {
				c.row.contact_id = OTHER_CONTACT_ID;
			},
			"row_mismatch",
		],
		[
			"row_invalid: claims is 0",
			(c: ClaimObj) => {
				c.row.claims = 0;
			},
			"row_invalid",
		],
		[
			"the channel is unknown",
			(c: ClaimObj) => {
				at(c.facts.candidate, "contact").channel = "fax";
			},
			"channel_unknown",
		],
		[
			"the candidate's number cannot be normalised",
			(c: ClaimObj) => {
				at(c.facts.candidate, "contact").address = "2025550100";
			},
			"address_not_normalisable",
		],
		[
			"the claim instant cannot be read",
			(c: ClaimObj) => {
				c.now = "soon";
			},
			"instant_not_normalisable",
		],
		[
			"the facts read gave no candidate",
			(c: ClaimObj) => {
				(c.facts as unknown as Obj).candidate = null;
			},
			"invalid_input",
		],
	] as const)("%s", (_, change, reason) => {
		const claim = claimFor(OWNER_ALERT);
		change(claim);
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([{ kind: "skip", reason }]);
		expect(ownerTasksOf(result)).toEqual([
			expect.objectContaining({
				kind: "owner_task",
				urgency: "urgent",
				reason: "owner_alert_skipped",
				detail: reason,
				dedupe_key: ROW_KEY,
				trigger_id: OWNER_ALERT,
				subject_id: null,
			}),
		]);
	});

	it("the facts fault before the candidate is read is keyed by the row, with no subject", () => {
		const claim = claimFor(OWNER_ALERT);
		(claim as unknown as Obj).facts = null;
		const result = plan(claim);
		expect(faultsOf(result)).toEqual([
			{ kind: "failed", fault: "facts_incomplete" },
		]);
		expect(ownerTasksOf(result)).toEqual([
			expect.objectContaining({
				urgency: "urgent",
				reason: "owner_alert_failed",
				dedupe_key: ROW_KEY,
				subject_id: null,
			}),
		]);
	});

	/* Kills K2: once bound, the emergency is named; the review kept address_changed so. */
	it.each([
		[
			"address_changed: the row holds another number",
			(c: ClaimObj) => {
				c.row.address = PHONE_B;
			},
		],
		[
			"a refusal on the merits (the switch is off)",
			(c: ClaimObj) => {
				c.facts.switches = {};
			},
		],
	] as const)("%s names the emergency and its one key", (_, change) => {
		const claim = claimFor(OWNER_ALERT);
		change(claim);
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toMatchObject([{ kind: "skip" }]);
		expect(ownerTasksOf(result)).toEqual([
			expect.objectContaining({
				urgency: "urgent",
				dedupe_key: `claim:owner_alert:subject:${SUBJECT_ID}`,
				subject_id: SUBJECT_ID,
			}),
		]);
	});

	/* Kills K3. */
	it("a dead letter keeps the emergency's key", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.row.attempts = 3;
		const result = plan(claim);
		expect(dispositions(result)).toEqual([
			{ kind: "dead", reason: "retry_limit" },
		]);
		expect(ownerTasksOf(result)).toEqual([
			expect.objectContaining({
				dedupe_key: `claim:owner_alert:subject:${SUBJECT_ID}`,
			}),
		]);
	});
});

describe("C8 (ruling 10, CLM-23): a digits-only id is not a safe id", () => {
	/* Kills K4. */
	it("a phone-shaped subject id is keyed by the row, and named nowhere", () => {
		const claim = claimFor(TRIGGER);
		subjectOf(claim).id = PHONE_ID;
		rekey(claim);
		claim.facts.events.push(
			event("reply", addMs(claim.now, -hours(1)), {
				address: claim.row.address,
				text: "can you stop by friday",
			}),
		);
		const result = plan(claim);
		expect(dispositions(result)).toEqual([
			{ kind: "skip", reason: "opt_out_uncertain" },
		]);
		const tasks = ownerTasksOf(result);
		expect(tasks.map((t) => t.dedupe_key)).toEqual([
			`claim:${TRIGGER}:row:row-1:opt_out_uncertain`,
		]);
		expect(tasks.map((t) => t.subject_id)).toEqual([null]);
		expect(JSON.stringify(tasks)).not.toContain(PHONE_ID);
	});

	it("a phone-shaped row id falls back to the key's id; a phone-shaped contact id is null", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.row.id = PHONE_ID;
		claim.row.claims = 0;
		const result = plan(claim);
		const tasks = ownerTasksOf(result);
		expect(tasks).toHaveLength(1);
		expect(tasks[0]?.dedupe_key).toBe(
			`claim:owner_alert:key:${claim.row.idempotency_key.slice(4)}`,
		);
		expect(JSON.stringify(tasks)).not.toContain(PHONE_ID);

		const customer = claimFor(TRIGGER);
		customer.row.contact_id = PHONE_ID;
		at(customer.facts.candidate, "contact").id = PHONE_ID;
		rekey(customer);
		customer.row.claims = 0;
		const refused = ownerTasksOf(plan(customer));
		expect(refused.map((t) => t.contact_id)).toEqual([null]);
		expect(JSON.stringify(refused)).not.toContain(PHONE_ID);
	});
});

describe("C8 (M10, M11): the fallbacks are read", () => {
	/* Kills M10. */
	it("two alert rows with unsafe row and subject ids have different keys, each its key's id", () => {
		const keys = ["a b", "c d"].map((subject) => {
			const claim = claimFor(OWNER_ALERT);
			subjectOf(claim).id = subject;
			rekey(claim);
			claim.row.id = "row 1";
			claim.facts.switches = {};
			const tasks = ownerTasksOf(plan(claim));
			expect(tasks.map((t) => t.dedupe_key)).toEqual([
				`claim:owner_alert:key:${claim.row.idempotency_key.slice(4)}`,
			]);
			return tasks[0]?.dedupe_key;
		});
		expect(new Set(keys).size).toBe(2);
	});

	/* Kills M11. */
	it("an alert row behind one accessor still names its trigger, row and urgency", () => {
		const claim = claimFor(OWNER_ALERT);
		Object.defineProperty(claim.row, "address", {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		let result: ReturnType<typeof planClaim> | undefined;
		expect(() => {
			result = planClaim(claim, { hash: () => "0".repeat(64) });
		}).not.toThrow();
		const tasks = ownerTasksOf(result as ReturnType<typeof planClaim>);
		expect(sendsOf(result as ReturnType<typeof planClaim>)).toEqual([]);
		expect(tasks).toEqual([
			expect.objectContaining({
				urgency: "urgent",
				reason: "owner_alert_skipped",
				trigger_id: OWNER_ALERT,
				dedupe_key: "claim:owner_alert:row:row-1",
				subject_id: null,
			}),
		]);
	});
});
