// Task 15 rebuild (D-027), EC-7 / W2-4 at the call session: an owner task written at call end never
// contradicts the stored record. The two cases the whole-wave review found, then pins on the texts
// that are true today. The checker (tests/support/w2_15r_task_truth.ts) compares each fact a task
// states (stored or not, confirmed or not, booked or not, the time, the service, the name) with
// the rows the database holds for the call after the end.
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { expectPresent } from "../../support/narrow.js";
import {
	awaitedCall,
	contactRows,
	reply,
} from "./confirmation_flow_support.js";
import { CA, proposingCall, saveDetails } from "./one_pending_support.js";
import { auditActions, type Harness, played, tools } from "./support.js";
import {
	actionsOf,
	bookingHeard,
	contradictionsOf,
	tasksOfCall,
} from "./w2_15r_support.js";

const TTL = { ...CA, limits: { pending_action_ttl_seconds: 180 } };
const LAPSE_MS = 200_000;
/** The corrected details the caller then rejects (different name and number). */
const CORRECTED = tools({
	id: "s2",
	name: "save_caller_details",
	args: { full_name: "Bea Lima", phone: "416 555 0177" },
});

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("EC-7 (W2-4): the cases the whole-wave review found", () => {
	test("EC-7a: details A confirmed and stored, corrected details B rejected, hang-up: no task says nothing was stored", async () => {
		const call = await proposingCall(
			[saveDetails(), CORRECTED, { events: say("What should I change?") }],
			{ judge: ["declined"] },
		);
		h = call.h;
		await played(h, call.events);
		await played(h, await reply(h, "Yes."));
		await reply(h, "No, that's not right.");
		// Setup guards: A is on the contact, verified; B was rejected by the caller.
		expect(
			(await actionsOf(h, "save_caller_details")).map((a) => a.status),
		).toEqual(["confirmed", "declined"]);
		const [contact] = await contactRows(h);
		expect(contact?.fullName).toBe("Ana Lima");
		expect(expectPresent(contact).nameVerifiedAt).not.toBeNull();
		await h.session.end("caller_hangup");
		expect(await contradictionsOf(h)).toEqual([]);
	});

	test("EC-7b: details lapse mid-call (review task raised), then proposed again and confirmed: at the end no task says they are unconfirmed or not stored", async () => {
		const call = await awaitedCall(
			[saveDetails("s2"), { events: say("Okay, noted.") }],
			{ config: TTL, judge: ["agreed"] },
		);
		h = call.h;
		h.services.clock.advance(LAPSE_MS);
		const events = await reply(h, "Sorry, what was that?");
		expect(await auditActions(h)).toContain("action_lapsed"); // the lapse path ran
		await played(h, events);
		await reply(h, "Yes.");
		expect(
			(await actionsOf(h, "save_caller_details")).map((a) => a.status),
		).toEqual(["expired", "confirmed"]);
		await h.session.end("caller_hangup");
		expect(await contradictionsOf(h)).toEqual([]);
	});
});

describe("EC-7 regression pins: task texts that are true today stay true", () => {
	test("EC-7 pin: details left pending at the end (stored unverified, review task)", async () => {
		const call = await proposingCall([saveDetails()]);
		h = call.h;
		await played(h, call.events);
		await h.session.end("caller_hangup");
		expect((await tasksOfCall(h)).length).toBeGreaterThan(0); // the checker had a task to read
		expect(await contradictionsOf(h)).toEqual([]);
	});

	test("EC-7 pin: details rejected with nothing confirmed before (nothing was stored is true)", async () => {
		const call = await proposingCall(
			[saveDetails(), { events: say("What should I change?") }],
			{ judge: ["declined"] },
		);
		h = call.h;
		await played(h, call.events);
		await reply(h, "No, that's not right.");
		await h.session.end("caller_hangup");
		expect((await tasksOfCall(h)).length).toBeGreaterThan(0);
		expect(await contradictionsOf(h)).toEqual([]);
	});

	test("EC-7 pin: a booking left pending at the end (one follow-up task)", async () => {
		const call = await bookingHeard([]);
		h = call.h;
		await h.session.end("caller_hangup");
		expect((await tasksOfCall(h)).length).toBeGreaterThan(0);
		expect(await contradictionsOf(h)).toEqual([]);
	});
});
