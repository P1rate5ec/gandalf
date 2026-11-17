// Helpers for the task 15 rebuild proofs (D-027, the end of a call): a model call the test holds
// at a gate (a promise it resolves, never a timer), a call whose details were confirmed and whose
// booking read-back was heard, a slot taken by another caller, and the stored rows the end of a
// call may change. Synthetic personal values only; phone numbers from the reserved 555-01xx range.
import { asc, eq } from "drizzle-orm";
import type { LlmEvent, LlmRequest } from "../../../src/adapters/llm/port.js";
import type { ScriptedStep } from "../../../src/adapters/llm/scripted.js";
import {
	appointments,
	auditEvents,
	calls,
	callTurns,
	contacts,
	leads,
	pendingActions,
	tasks,
	toolInvocations,
} from "../../../src/db/schema.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { SCHEDULING_CONFIG } from "../../integration/services/support.js";
import { taskContradictions } from "../../support/w2_15r_task_truth.js";
import { reply } from "./confirmation_flow_support.js";
import { proposingCall } from "./one_pending_support.js";
import { collect, type Harness, played, tools } from "./support.js";

export { SCHEDULING_CONFIG };
export const TIMEZONE = "America/Toronto";
/** Monday 2030-01-07, 11:00 and 12:00 Toronto: bookable under SCHEDULING_CONFIG at START. */
export const SLOT = "2030-01-07T16:00:00.000Z";
export const SLOT2 = "2030-01-07T17:00:00.000Z";
export const PURPOSE = "deck estimate";
/** The model's model-call timer is real; a held model must never time out while the test runs. */
export const HELD_TIMEOUT_MS = 3_600_000;

export const book = (id: string, starts_at: string): ScriptedStep =>
	tools({
		id,
		name: "book_appointment",
		args: { starts_at, purpose: PURPOSE },
	});

/** A gate the test opens: `wait` resolves once `open()` was called. */
export function gate(): { wait: Promise<void>; open: () => void } {
	let open: () => void = () => {};
	const wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { wait, open };
}

/**
 * Holds the NEXT model call of the harness until `held` resolves: its request is recorded and
 * its scripted step consumed at once, but no event of it reaches the session before the gate
 * opens. `reached` turns true when that call has started (the turn is now in flight).
 */
export function holdNextModelCall(
	h: Harness,
	held: Promise<void>,
): { reached: boolean } {
	const state = { reached: false };
	const original = h.scripted.stream.bind(h.scripted);
	let armed = true;
	h.scripted.stream = (request: LlmRequest, signal: AbortSignal) => {
		const inner = original(request, signal);
		if (!armed) return inner;
		armed = false;
		state.reached = true;
		return (async function* (): AsyncGenerator<LlmEvent> {
			await held;
			yield* inner;
		})();
	};
	return state;
}

/** A turn consumed in the background; its events and any error are kept. */
export function background(events: AsyncIterable<OutputEvent>) {
	const state: {
		done: boolean;
		events: OutputEvent[];
		error: unknown;
		finished: Promise<void>;
	} = {
		done: false,
		events: [],
		error: undefined,
		finished: Promise.resolve(),
	};
	state.finished = (async () => {
		try {
			for await (const event of events) state.events.push(event);
		} catch (error) {
			state.error = error;
		} finally {
			state.done = true;
		}
	})();
	return state;
}

/**
 * A call on the scheduling business: the caller's details proposed, heard and confirmed ("Yes."),
 * then the model proposes `book(b1, slot)` in that same turn and its read-back is reported heard
 * to the end, so the booking is the awaited action. `later` serve the model calls after that.
 */
export async function bookingHeard(
	later: ScriptedStep[],
	options: { slot?: string; config?: unknown } = {},
) {
	const call = await proposingCall(
		[
			tools({
				id: "s1",
				name: "save_caller_details",
				args: { full_name: "Ana Lima", phone: "416 555 0101" },
			}),
			book("b1", options.slot ?? SLOT),
			...later,
		],
		{ config: options.config ?? SCHEDULING_CONFIG },
	);
	const { h } = call;
	await played(h, call.events);
	await played(h, await reply(h, "Yes."));
	const booking = await actionOf(h, "book_appointment");
	if (booking.status !== "proposed" || booking.readBackSpokenAt === null)
		throw new Error(
			"precondition: the booking read-back is not pending and heard",
		);
	const details = await actionOf(h, "save_caller_details");
	if (details.status !== "confirmed")
		throw new Error("precondition: the details were not confirmed");
	return { h, bookingId: booking.id };
}

/** Another caller takes `starts_at` (a booked appointment of another contact, no call). */
export async function takeSlot(h: Harness, starts_at: string): Promise<void> {
	const contactId = "00000000-0000-4000-8000-0000000f0001";
	await h.db
		.insert(contacts)
		.values({ id: contactId, fullName: "Other Caller" });
	const start = new Date(starts_at);
	await h.db.insert(appointments).values({
		id: "00000000-0000-4000-8000-0000000f0002",
		contactId,
		resourceId: "estimator",
		startsAt: start,
		endsAt: new Date(start.getTime() + 60 * 60_000),
		status: "booked",
		purpose: "other visit",
	});
}

export async function actionsOf(h: Harness, tool?: string) {
	const rows = await h.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.callId, h.session.callId))
		.orderBy(asc(pendingActions.createdAt), asc(pendingActions.id));
	return tool === undefined ? rows : rows.filter((r) => r.toolName === tool);
}

/** The newest action of `tool` on the call. */
export async function actionOf(h: Harness, tool: string) {
	const row = (await actionsOf(h, tool)).at(-1);
	if (row === undefined) throw new Error(`no ${tool} action`);
	return row;
}

export function tasksOfCall(h: Harness) {
	return h.db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, h.session.callId))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

export async function callRowOf(h: Harness) {
	const [row] = await h.db
		.select()
		.from(calls)
		.where(eq(calls.id, h.session.callId));
	if (row === undefined) throw new Error("no call row");
	return row;
}

export async function auditsOfCall(h: Harness) {
	return h.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.callId, h.session.callId))
		.orderBy(asc(auditEvents.id));
}

export async function turnRows(h: Harness) {
	return h.db
		.select()
		.from(callTurns)
		.where(eq(callTurns.callId, h.session.callId))
		.orderBy(asc(callTurns.seq));
}

export async function leadRows(h: Harness) {
	return h.db.select().from(leads).where(eq(leads.callId, h.session.callId));
}

export async function invocationRows(h: Harness) {
	return h.db
		.select()
		.from(toolInvocations)
		.where(eq(toolInvocations.callId, h.session.callId));
}

export async function bookedAppointments(h: Harness) {
	return (
		await h.db
			.select()
			.from(appointments)
			.where(eq(appointments.createdByCallId, h.session.callId))
	).filter((a) => a.status === "booked");
}

/** EC-7: every owner task of the call agrees with the stored rows (the checker's lines when not). */
export function contradictionsOf(h: Harness): Promise<string[]> {
	return taskContradictions({
		db: h.db,
		call_id: h.session.callId,
		timezone: TIMEZONE,
	});
}

export function speech(h: Harness, text: string) {
	return collect(h.session.handleInput({ kind: "speech", text }));
}
