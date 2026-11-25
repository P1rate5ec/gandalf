import { eq } from "drizzle-orm";
import { appointments } from "../db/schema.js";
import { formatSlotForSpeech } from "../domain/scheduling/index.js";
import { isUuid, type ServiceDeps } from "./deps.js";
import type { PendingActionRow } from "./pending_actions.js";
import { raise, resultOf } from "./settle_details.js";

/*
 * Task 15 rebuild (D-027 narrowing D-038), EC-5 and EC-5d: a booking or a move the caller said
 * yes to, whose time was taken between the read-back and the yes (the commit failed with
 * `slot_taken`), is unfinished business when the call ends, unless a later action of the same
 * tool on the call was confirmed. Each such time gets one owner task naming it (its spoken label
 * in the business timezone and its ISO instant: the business's own slot, never caller data),
 * linked to the call and its contact by `upsertTaskForCall`; a move is linked to the visit's own
 * contact (a visit number proves a visit on a call that has no contact). Runs inside the end's
 * transaction.
 */

const BOOK = "book_appointment";
const MOVE = "reschedule_appointment";
const SLOT_FIELD: Record<string, string> = {
	[BOOK]: "starts_at",
	[MOVE]: "new_starts_at",
};

/** The time a lost action asked for, or undefined when it is not a lost booking or move. */
function lostTime(row: PendingActionRow): Date | undefined {
	const field = SLOT_FIELD[row.toolName];
	if (field === undefined || row.status !== "failed") return undefined;
	if (resultOf(row).code !== "slot_taken") return undefined;
	const raw = (row.payload as Record<string, unknown> | null)?.[field];
	if (typeof raw !== "string") return undefined;
	const at = new Date(raw);
	return Number.isNaN(at.getTime()) ? undefined : at;
}

function taskFor(
	tool: string,
	label: string,
	iso: string,
): { title: string; body: string } {
	if (tool === MOVE)
		return {
			title: `Appointment move not made: the new time was taken (${iso})`,
			body: `The caller said yes to moving their appointment to ${label} (${iso}), but that time was taken before the move could be made. The appointment was not moved and keeps its earlier time. Call the caller back to choose another time.`,
		};
	return {
		title: `Booking not made: the time was taken (${iso})`,
		body: `The caller said yes to a booking for ${label} (${iso}), but that time was taken before it could be booked. No appointment was made for that time. Call the caller back to choose another time.`,
	};
}

/** The contact of the visit a lost move was for; undefined for a booking. */
async function visitContact(
	deps: ServiceDeps,
	row: PendingActionRow,
): Promise<string | undefined> {
	const id = (row.payload as Record<string, unknown> | null)?.appointment_id;
	if (row.toolName !== MOVE || typeof id !== "string" || !isUuid(id))
		return undefined;
	const [visit] = await deps.db
		.select({ contactId: appointments.contactId })
		.from(appointments)
		.where(eq(appointments.id, id));
	return visit?.contactId ?? undefined;
}

/**
 * Inside the caller's transaction, `actions` latest first: one task per lost time with no later
 * confirmed action of its tool. Returns whether a task stands.
 */
export async function raiseLostSlots(
	deps: ServiceDeps,
	call_id: string,
	actions: readonly PendingActionRow[],
): Promise<boolean> {
	let task = false;
	const timezone = deps.config.locale.timezone ?? "UTC";
	const now = deps.clock.now();
	for (let i = 0; i < actions.length; i++) {
		const row = actions[i];
		if (row === undefined) continue;
		const at = lostTime(row);
		if (at === undefined) continue;
		const laterConfirmed = actions
			.slice(0, i)
			.some((a) => a.toolName === row.toolName && a.status === "confirmed");
		if (laterConfirmed) continue;
		const iso = at.toISOString();
		const slot = { starts_at: at, ends_at: new Date(at.getTime() + 60_000) };
		const label = formatSlotForSpeech(slot, timezone, now);
		const { title, body } = taskFor(row.toolName, label, iso);
		task =
			(await raise(
				deps,
				call_id,
				{ kind: "follow_up", title },
				body,
				await visitContact(deps, row),
			)) || task;
	}
	return task;
}
