// Task 15 rebuild (D-027), EC-7: the task-truth checker (tests/support/w2_15r_task_truth.ts) can tell
// right from wrong. Each case writes a call's rows through the services, then a task text that is
// true or false about them, and asserts what the checker says. These pass today: they prove the
// instrument the EC-7 proofs rely on, not the code under test.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	appointments,
	contacts,
	pendingActions,
} from "../../../src/db/schema.js";
import { formatSlotForSpeech } from "../../../src/domain/scheduling/index.js";
import { startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import {
	upsertLeadForCall,
	upsertTaskForCall,
} from "../../../src/services/intake.js";
import { propose } from "../../../src/services/pending_actions.js";
import {
	namesTime,
	taskContradictions,
} from "../../support/w2_15r_task_truth.js";
import { createTestDeps, type TestDeps } from "./support.js";

const TZ = "America/Toronto";
const CA = { locale: { default_country: "CA", timezone: TZ } };
const A = { full_name: "Ana Testfake", phone_e164: "+14165550123" };
const B = { full_name: "Bea Testfake", phone_e164: "+14165550177" };
const SLOT = "2030-01-07T16:00:00.000Z";
const SLOT2 = "2030-01-07T17:00:00.000Z";

let deps: TestDeps;
let callId: string;
beforeEach(async () => {
	deps = await createTestDeps(CA);
	const { call } = await startCall(deps, {
		provider: "testvoice",
		provider_call_id: "truth-1",
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	callId = call.id;
});
afterEach(async () => {
	await deps.close();
});

async function action(
	tool_name: string,
	payload: Record<string, unknown>,
	status: "proposed" | "confirmed" | "declined" | "expired" | "failed",
): Promise<string> {
	const { action_id } = await propose(deps, {
		call_id: callId,
		tool_name,
		payload,
		read_back: `I have the ${tool_name} request.`,
	});
	if (status !== "proposed")
		await deps.db
			.update(pendingActions)
			.set({ status, resolvedAt: deps.clock.now() })
			.where(eq(pendingActions.id, action_id));
	return action_id;
}

async function task(title: string, body: string): Promise<void> {
	await upsertTaskForCall(deps, callId, {
		kind: "review_unverified",
		title,
		body,
		match: "kind_and_title",
		actor: "system",
	});
}

const check = () =>
	taskContradictions({ db: deps.db, call_id: callId, timezone: TZ });
const label = (iso: string) =>
	formatSlotForSpeech(
		{ starts_at: new Date(iso), ends_at: new Date(iso) },
		TZ,
		new Date(iso),
	);

describe("EC-7 checker: it flags what contradicts the rows", () => {
	test("R1: 'Nothing was stored' while details confirmed on this call are on the contact", async () => {
		await action("save_caller_details", A, "confirmed");
		await saveConfirmedCallerDetails(deps, callId, A);
		await action("save_caller_details", B, "declined");
		await task(
			"Review caller details the caller rejected",
			"The caller rejected the details read back. Nothing was stored; call back.",
		);
		expect((await check()).map((p) => p.slice(0, 2))).toEqual(["R1"]);
	});

	test("R2: 'not confirmed' while the latest details action is confirmed", async () => {
		await action("save_caller_details", A, "expired");
		await action("save_caller_details", A, "confirmed");
		await task(
			"Review caller details",
			"The caller's details were read back but not confirmed during the call.",
		);
		expect((await check()).some((p) => p.startsWith("R2"))).toBe(true);
	});

	test("R4: 'stored flagged unverified' while nothing from the call is on a contact", async () => {
		await action("save_caller_details", A, "expired");
		await task(
			"Review caller details",
			"They are stored flagged unverified; confirm them with the caller.",
		);
		expect((await check()).map((p) => p.slice(0, 2))).toEqual(["R4"]);
	});

	test("R5 and R7: a booking claimed at a time nothing on the call holds", async () => {
		await action(
			"book_appointment",
			{ starts_at: SLOT, purpose: "deck estimate" },
			"failed",
		);
		await task(
			"Booking follow-up",
			`The caller is booked for ${label(SLOT2)}.`,
		);
		const found = await check();
		expect(found.some((p) => p.startsWith("R5"))).toBe(true);
		expect(found.some((p) => p.startsWith("R7"))).toBe(true);
	});

	test("R9: 'without a lead, appointment or task' while the call has a lead", async () => {
		await upsertLeadForCall(deps, callId, {
			kind: "construction",
			job_type: "deck",
		});
		await task(
			"Review call",
			"The assistant ended this call without a lead, appointment or task.",
		);
		expect((await check()).map((p) => p.slice(0, 2))).toEqual(["R9"]);
	});
});

describe("EC-7 checker: it passes what agrees with the rows", () => {
	test("true texts about stored, unverified, agreed and lost bookings give no line", async () => {
		await action("save_caller_details", A, "expired");
		await saveUnverifiedCallerDetails(deps, callId, A);
		await action(
			"book_appointment",
			{ starts_at: SLOT, purpose: "deck estimate" },
			"failed",
		);
		const [contact] = await deps.db.select().from(contacts);
		await deps.db.insert(appointments).values({
			id: "00000000-0000-4000-8000-0000000f0101",
			contactId: contact?.id ?? "",
			resourceId: "estimator",
			startsAt: new Date(SLOT2),
			endsAt: new Date(new Date(SLOT2).getTime() + 3_600_000),
			status: "booked",
			purpose: "deck estimate",
			createdByCallId: callId,
		});
		await task(
			"Review unconfirmed caller details",
			"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.",
		);
		await task(
			"Booking lost",
			`The caller agreed to a book_appointment for ${label(SLOT)}, but that time was taken before it was booked. The caller is booked for ${label(SLOT2)} instead.`,
		);
		expect(await check()).toEqual([]);
	});

	test("namesTime accepts the ISO instant and the spoken label, with or without the year", () => {
		expect(namesTime(`at ${SLOT}`, SLOT, TZ)).toBe(true);
		expect(namesTime(`for ${label(SLOT)}.`, SLOT, TZ)).toBe(true);
		expect(
			namesTime("for Monday, January 7th, 2030 at 11:00 AM.", SLOT, TZ),
		).toBe(true);
		expect(namesTime(`for ${label(SLOT2)}.`, SLOT, TZ)).toBe(false);
	});
});
