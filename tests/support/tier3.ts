// Wave 3 tasks 3a and 3b (K-01, K-08): shared setup and the pinned words of the tier-3 proofs.
// Fictional data only. Nothing here imports the code under test: the spoken lines are written
// out, so a changed word in `src/tools/outcome_lines.ts` fails the tests that compare with them.
import { asc, eq } from "drizzle-orm";
import {
	appointments,
	auditEvents,
	contacts,
	pendingActions,
	tasks,
	toolInvocations,
} from "../../src/db/schema.js";
import { formatSlotForSpeech } from "../../src/domain/scheduling/index.js";
import type { ServiceDeps } from "../../src/services/deps.js";

/** Rows SL-2, SL-3 and SL-4 of the plan's table "Spoken lines": the main line, then its variants. */
export const SL2 = [
	"I can't change appointments myself, so I've passed your request to the team. Nothing has changed for now.",
	"I've passed that to the team as well. Nothing has changed for now.",
] as const;
export const SL3 = [
	"I can't go through appointments on this call, so I've asked the team to help you with that.",
	"I've asked the team about that as well. I can't go through appointments on this call.",
] as const;
export const SL4 = [
	"I'll pass that to the team. What's the best number for them to reach you on?",
	"I'll pass that on too. Which number should the team use for you?",
] as const;

/** The three tier-3 tools: the change kind each records, its fixed task title, its main line. */
export const TIER3 = [
	{
		name: "cancel_appointment",
		change: "cancel",
		title: "Caller asked to cancel an appointment",
		lines: SL2,
	},
	{
		name: "reschedule_appointment",
		change: "reschedule",
		title: "Caller asked to reschedule an appointment",
		lines: SL2,
	},
	{
		name: "get_my_appointments",
		change: "list",
		title: "Caller asked about their appointments",
		lines: SL3,
	},
] as const;
export type Tier3Tool = (typeof TIER3)[number];

/** Task 3b: the title of the registry's fallback task for a tier-3 request (one per tool name). */
export const fallbackTitle = (tool_name: string) =>
	`A caller request the team must handle: ${tool_name}`;

/** The fixed second part of every change-request task body. */
export const BODY_TAIL = (call_id: string) =>
	`Nothing was changed or disclosed on the call. What the caller asked for is in the call's transcript. Call: ${call_id}.`;

/** The line every seeded customer of these proofs owns. */
export const LINE = "+14165550101";
/** Tuesday 2030-01-08 10:00 Toronto, one day after the manual clock's start. */
export const APPOINTMENT_AT = "2030-01-08T15:00:00.000Z";
export const PURPOSE = "kitchen estimate for the Lima house";
/** Fixed ids: the seed draws nothing from the test's id generator, so twin databases stay in step. */
export const CONTACT_ID = "aaaaaaaa-0000-4000-8000-000000000001";
export const APPOINTMENT_ID = "bbbbbbbb-0000-4000-8000-000000000001";

/**
 * A customer as an EARLIER call left them: the line as their own (`caller_id`), every field
 * stamped verified an hour ago. This is the row `callerOwnsContact` trusted (review T4-1).
 */
export async function seedCustomer(
	deps: ServiceDeps,
	options: {
		id?: string;
		phone?: string;
		ownership?: "caller_id" | "stated";
		deleted?: boolean;
	} = {},
): Promise<string> {
	const earlier = new Date(deps.clock.now().getTime() - 3_600_000);
	const id = options.id ?? CONTACT_ID;
	await deps.db.insert(contacts).values({
		id,
		fullName: "Ana Lima",
		phoneE164: options.phone ?? LINE,
		phoneOwnership: options.ownership ?? "caller_id",
		email: "ana@example.com",
		nameVerifiedAt: earlier,
		phoneVerifiedAt: earlier,
		emailVerifiedAt: earlier,
		deletedAt: options.deleted === true ? earlier : null,
		createdAt: earlier,
		updatedAt: earlier,
	});
	return id;
}

/** One booked, upcoming appointment of the contact. */
export async function seedAppointment(
	deps: ServiceDeps,
	contact_id: string = CONTACT_ID,
	options: { id?: string; starts_at?: string } = {},
): Promise<string> {
	const earlier = new Date(deps.clock.now().getTime() - 3_600_000);
	const startsAt = new Date(options.starts_at ?? APPOINTMENT_AT);
	const id = options.id ?? APPOINTMENT_ID;
	await deps.db.insert(appointments).values({
		id,
		contactId: contact_id,
		resourceId: "estimator",
		startsAt,
		endsAt: new Date(startsAt.getTime() + 3_600_000),
		status: "booked",
		purpose: PURPOSE,
		createdAt: earlier,
		updatedAt: earlier,
	});
	return id;
}

/** How the code would say the seeded appointment's time (Toronto), e.g. "Tuesday, January 8th at 10:00 AM". */
export function appointmentLabel(deps: ServiceDeps, iso = APPOINTMENT_AT) {
	const starts_at = new Date(iso);
	return formatSlotForSpeech(
		{ starts_at, ends_at: new Date(starts_at.getTime() + 3_600_000) },
		"America/Toronto",
		deps.clock.now(),
	);
}

/** Everything of the seeded appointment a result, a task or a model request must never carry. */
export function appointmentSecrets(deps: ServiceDeps): string[] {
	return [
		APPOINTMENT_ID,
		APPOINTMENT_AT,
		"2030-01-08",
		appointmentLabel(deps),
		"January 8",
		"10:00",
		PURPOSE,
	];
}

/** The rows a tier-3 request must leave exactly as they were. */
export async function untouchable(deps: ServiceDeps) {
	return {
		appointments: await deps.db
			.select()
			.from(appointments)
			.orderBy(asc(appointments.id)),
		contacts: await deps.db.select().from(contacts).orderBy(asc(contacts.id)),
		pending_actions: await deps.db
			.select()
			.from(pendingActions)
			.orderBy(asc(pendingActions.id)),
	};
}

export async function tasksOfCall(deps: ServiceDeps, call_id: string) {
	return deps.db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, call_id))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

export async function auditOfCall(deps: ServiceDeps, call_id: string) {
	return deps.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.callId, call_id))
		.orderBy(asc(auditEvents.id));
}

export async function invocationsOfCall(deps: ServiceDeps, call_id: string) {
	return deps.db
		.select()
		.from(toolInvocations)
		.where(eq(toolInvocations.callId, call_id))
		.orderBy(asc(toolInvocations.createdAt), asc(toolInvocations.id));
}

/** Every UUID replaced by one word, for comparing two runs whose only difference may be ids. */
export const withoutIds = (text: string): string =>
	text.replace(
		/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
		"<id>",
	);
