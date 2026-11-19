import { describe, expect, test } from "vitest";
import {
	APPOINTMENT_STATUSES,
	CALL_END_REASONS,
	LEAD_STATUSES,
	NEGOTIATION_DECISIONS,
	OUTBOUND_MESSAGE_STATUSES,
	PENDING_ACTION_STATUSES,
	PRODUCT_REQUEST_STATUSES,
	RECORDING_CONSENTS,
	TASK_STATUSES,
} from "../../../src/domain/shared/enums.js";
import { type Tone, toneOf } from "../../../src/http/admin/tone.js";

/*
 * The colour grammar of the inspection UI: mint = the system acted or something is
 * complete or verified; copper = a person's decision or follow-up is waiting; danger =
 * urgent or failed; everything else neutral. One row per value a page can show.
 */
const EXPECTED: Record<string, Tone> = {
	// tasks
	open: "copper",
	in_progress: "copper",
	done: "mint",
	cancelled: "neutral",
	// leads
	new: "copper",
	contacted: "copper",
	qualified: "copper",
	estimate_scheduled: "copper",
	quoted: "copper",
	won: "mint",
	lost: "neutral",
	// appointments
	booked: "copper",
	completed: "mint",
	no_show: "copper",
	// product requests
	pending_owner_approval: "copper",
	approved: "mint",
	rejected: "neutral",
	fulfilled: "mint",
	// pending actions
	proposed: "copper",
	confirmed: "mint",
	superseded: "neutral",
	expired: "neutral",
	declined: "neutral",
	failed: "danger",
	// negotiation decisions
	disabled: "neutral",
	accept: "mint",
	counter: "mint",
	reject: "neutral",
	escalate: "copper",
	stopped: "neutral",
	// outbound messages
	pending_approval: "copper",
	sent: "mint",
	// tool invocations (text column with a check constraint)
	ok: "mint",
	refused: "neutral",
	error: "danger",
	// consent records (text column with a check constraint)
	given: "mint",
	disclosed: "mint",
	// recording consent
	not_applicable: "neutral",
	not_asked: "neutral",
	granted: "mint",
	// call end reasons
	caller_hangup: "neutral",
	assistant_hangup: "neutral",
	transferred: "mint",
	voicemail: "neutral",
	limit_reached: "copper",
	provider_failure: "danger",
	internal_failure: "danger",
	// labels the pages add
	urgent: "danger",
	verified: "mint",
	unverified: "neutral",
	interrupted: "neutral",
	inactive: "neutral",
	seeded: "neutral",
	simulated: "neutral",
	deleted: "neutral",
};

describe("tone mapping", () => {
	test.each(Object.entries(EXPECTED))("%s is %s", (value, tone) => {
		expect(toneOf(value)).toBe(tone);
	});

	test("every status vocabulary value a page can show has a row", () => {
		const shown = [
			...TASK_STATUSES,
			...LEAD_STATUSES,
			...APPOINTMENT_STATUSES,
			...PRODUCT_REQUEST_STATUSES,
			...PENDING_ACTION_STATUSES,
			...NEGOTIATION_DECISIONS,
			...OUTBOUND_MESSAGE_STATUSES,
			...RECORDING_CONSENTS,
			...CALL_END_REASONS,
			"ok",
			"refused",
			"error",
			"given",
			"declined",
			"disclosed",
		];
		for (const value of shown) expect(EXPECTED, value).toHaveProperty(value);
	});

	test("an unknown value is neutral, never a signal colour", () => {
		for (const value of ["", "something_else", "URGENT", "Done", "<b>"]) {
			expect(toneOf(value), value).toBe("neutral");
		}
	});

	test("danger is kept for urgent and failed values only", () => {
		const danger = Object.entries(EXPECTED).filter(([, t]) => t === "danger");
		expect(danger.map(([v]) => v).sort()).toEqual([
			"error",
			"failed",
			"internal_failure",
			"provider_failure",
			"urgent",
		]);
	});
});
