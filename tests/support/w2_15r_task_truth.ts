// Task 15 rebuild (D-027, EC-7 / W2-4): an owner task never contradicts the stored record.
//
// A small checker that reads a call's owner tasks and compares every fact their text states with
// the rows the database holds for that call at that moment. It knows the fact families the task
// texts use today (and the ones task 15 adds); each rule names what it checks:
//
// R1 "nothing was stored" / "they have not been stored" (a claim about ALL details): false when
//    the call's contact holds a value from any save_caller_details payload of the call.
// R2 "not confirmed" / "unconfirmed" / "did not (finish) confirm(ing)" / "before ... confirmed":
//    false when the LATEST action of a tool the text is about is confirmed.
// R3 "the caller confirmed" / "agreed" (positive): false unless an action of that tool went
//    through confirmation (status confirmed or failed).
// R4 "stored (flagged) unverified": false unless a payload value of the call is on the contact
//    with no verification stamp for that field.
// R5 "booked" (positive; not in a sentence with "not", "never" or "before"): false unless the
//    call booked an appointment (at the named time, if any).
// R6 "not booked" / "not carried out" about a booking: false when the call booked an appointment
//    at the named time (or, with no time named, when the latest booking action is confirmed).
// R7 every time the text names (an ISO instant or a spoken slot label in the business timezone)
//    is the time of an action payload or an appointment of the call.
// R8 a name the text gives as stored or on record is the contact's stored name.
// R9 "without a lead, appointment or task": false when the call has a lead or an appointment.
// R10 a service (a payload purpose) named next to a time belongs to the same payload or booking.
//
// A sentence is about the tools it names (a tool name; "details" for save_caller_details;
// "booking" or "appointment" for book_appointment); a sentence that names none is about the
// tools its task names anywhere (title or body). Titles are checked like bodies: they are text the
// owner reads.
import { and, asc, eq } from "drizzle-orm";
import type { Database } from "../../src/db/client.js";
import {
	appointments,
	calls,
	contacts,
	leads,
	pendingActions,
	tasks,
} from "../../src/db/schema.js";
import { formatSlotForSpeech } from "../../src/domain/scheduling/index.js";

const DETAILS = "save_caller_details";
const BOOK = "book_appointment";

export interface TaskTruthInput {
	db: Database;
	call_id: string;
	/** The business timezone (labels are spoken in it); default UTC. */
	timezone?: string;
}

type Action = typeof pendingActions.$inferSelect;
type Contact = typeof contacts.$inferSelect;

function valuesOf(payload: unknown): {
	name?: string;
	phones: string[];
	email?: string;
} {
	const p = (payload ?? {}) as Record<string, unknown>;
	const str = (v: unknown) =>
		typeof v === "string" && v !== "" ? v : undefined;
	const phones = [str(p.phone_e164), str(p.phone_raw)].filter(
		(v): v is string => v !== undefined,
	);
	const out: { name?: string; phones: string[]; email?: string } = { phones };
	const name = str(p.full_name);
	if (name !== undefined) out.name = name;
	const email = str(p.email);
	if (email !== undefined) out.email = email;
	return out;
}

/** Which of a payload's values the contact holds, and whether each is verified. */
function held(
	contact: Contact | undefined,
	payload: unknown,
): { verified: boolean }[] {
	if (contact === undefined || contact.deletedAt !== null) return [];
	const v = valuesOf(payload);
	const out: { verified: boolean }[] = [];
	if (v.name !== undefined && contact.fullName === v.name)
		out.push({ verified: contact.nameVerifiedAt !== null });
	for (const phone of v.phones) {
		if (contact.phoneE164 === phone)
			out.push({ verified: contact.phoneVerifiedAt !== null });
		else if (contact.phoneRaw === phone) out.push({ verified: false });
	}
	if (v.email !== undefined && contact.email === v.email)
		out.push({ verified: contact.emailVerifiedAt !== null });
	return out;
}

const WEEKDAY = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";
const MONTH =
	"(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const LABEL = new RegExp(
	`${WEEKDAY}, ${MONTH} \\d{1,2}(?:st|nd|rd|th)(?:, \\d{4})? at \\d{1,2}:\\d{2} (?:AM|PM)`,
	"g",
);
const ISO =
	/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})/g;

/** Every way the text may name the instant `iso`: the instant itself or its spoken label. */
export function timeForms(iso: string, timezone = "UTC"): string[] {
	const starts_at = new Date(iso);
	const slot = { starts_at, ends_at: new Date(starts_at.getTime() + 60_000) };
	const sameYear = formatSlotForSpeech(slot, timezone, starts_at);
	const otherYear = formatSlotForSpeech(
		slot,
		timezone,
		new Date(starts_at.getTime() + 2 * 366 * 86_400_000),
	);
	return [starts_at.toISOString(), iso, sameYear, otherYear];
}

/** True when `text` names the instant `iso` (as an ISO instant or a spoken slot label). */
export function namesTime(
	text: string,
	iso: string,
	timezone = "UTC",
): boolean {
	return timeForms(iso, timezone).some((form) => text.includes(form));
}

function sentences(text: string): string[] {
	return text
		.split(/(?<=[.;!?])\s+/)
		.map((s) => s.trim())
		.filter((s) => s !== "");
}

function toolsNamed(text: string, known: readonly string[]): string[] {
	const found = new Set<string>();
	for (const tool of known) if (text.includes(tool)) found.add(tool);
	if (/\bdetails\b/i.test(text)) found.add(DETAILS);
	// `\b` does not split "book_appointment" (the underscore is a word character).
	if (/\b(booking|appointment)s?\b/i.test(text)) found.add(BOOK);
	return [...found];
}

const R1 = [
	/\bnothing (was|is|has been) (stored|saved)\b/i,
	/\b(they|these details|the details|the caller's details|them)\b[^.;]*\b(have|has) not been (stored|saved)\b/i,
];
const R2 = [
	/\b(not|never) (been )?confirmed\b/i,
	/\bunconfirmed\b/i,
	/\bdid not (finish )?confirm(ing)?\b/i,
	/\bbefore (the caller|new details were|they were|it was) confirmed\b/i,
	/\bbefore the caller confirmed\b/i,
];
const R3 = /\b(confirmed|agreed)\b/i;
const R4 = /\bstored (flagged )?unverified\b/i;
const R5 = /\b(is|was|been|are|were|you're) booked\b/i;
const R6 = [
	/\bnot (been )?booked\b/i,
	/\bbefore it (was|could be) booked\b/i,
	/\bno (appointment|booking) was (made|booked)\b/i,
	/\bnot carried out\b/i,
];
const R9 = /\bwithout a lead, appointment or task\b/i;

/**
 * The contradictions between the call's owner tasks and its stored rows, one line each
 * (`<rule> task "<title>": <sentence>`). Empty when every stated fact agrees.
 */
export async function taskContradictions(
	input: TaskTruthInput,
): Promise<string[]> {
	const { db, call_id } = input;
	const tz = input.timezone ?? "UTC";
	const [call] = await db.select().from(calls).where(eq(calls.id, call_id));
	const contact =
		call?.contactId === null || call?.contactId === undefined
			? undefined
			: (
					await db
						.select()
						.from(contacts)
						.where(eq(contacts.id, call.contactId))
				)[0];
	const actions: Action[] = await db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.callId, call_id))
		.orderBy(asc(pendingActions.createdAt), asc(pendingActions.id));
	const booked = (
		await db
			.select()
			.from(appointments)
			.where(
				and(
					eq(appointments.createdByCallId, call_id),
					eq(appointments.status, "booked"),
				),
			)
	).map((a) => ({ iso: a.startsAt.toISOString(), purpose: a.purpose }));
	const leadCount = (
		await db.select().from(leads).where(eq(leads.callId, call_id))
	).length;
	const taskRows = await db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, call_id))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));

	const known = [...new Set(actions.map((a) => a.toolName))];
	const latest = (tool: string): Action | undefined =>
		actions.filter((a) => a.toolName === tool).at(-1);
	const details = actions.filter((a) => a.toolName === DETAILS);
	const storedFromCall = details.some(
		(a) => held(contact, a.payload).length > 0,
	);
	const unverifiedFromCall = details.some((a) =>
		held(contact, a.payload).some((h) => !h.verified),
	);
	const payloadTimes = actions.flatMap((a) => {
		const p = (a.payload ?? {}) as Record<string, unknown>;
		// book_appointment names `starts_at`; reschedule_appointment names `new_starts_at`.
		const iso = p.starts_at ?? p.new_starts_at;
		return typeof iso === "string" ? [{ iso, purpose: p.purpose }] : [];
	});
	const allTimes = [...payloadTimes, ...booked];
	const names = [
		...new Set(
			[
				...details.map((a) => valuesOf(a.payload).name),
				contact?.fullName ?? undefined,
			].filter((n): n is string => typeof n === "string" && n !== ""),
		),
	];
	const purposes = [
		...new Set(
			allTimes
				.map((t) => t.purpose)
				.filter((p): p is string => typeof p === "string" && p !== ""),
		),
	];

	const problems: string[] = [];
	for (const task of taskRows) {
		const whole = `${task.title}. ${task.body ?? ""}`;
		const subject = toolsNamed(whole, known);
		for (const s of [task.title, ...sentences(task.body ?? "")]) {
			const about = toolsNamed(s, known);
			const tools = about.length > 0 ? about : subject;
			const say = (rule: string) =>
				problems.push(`${rule} task "${task.title}": ${s}`);
			const times = [...(s.match(ISO) ?? []), ...(s.match(LABEL) ?? [])];
			const matchTime = (text: string) =>
				allTimes.find((t) => timeForms(t.iso, tz).includes(text));
			const negativeConfirm = R2.some((r) => r.test(s));
			if (!/^\s*some\b/i.test(s) && R1.some((r) => r.test(s)) && storedFromCall)
				say("R1");
			if (negativeConfirm) {
				for (const tool of tools)
					if (latest(tool)?.status === "confirmed") say(`R2(${tool})`);
			} else if (R3.test(s)) {
				for (const tool of tools)
					if (
						!actions.some(
							(a) =>
								a.toolName === tool &&
								(a.status === "confirmed" || a.status === "failed"),
						)
					)
						say(`R3(${tool})`);
			}
			if (R4.test(s) && !/\bnot\b/i.test(s) && !unverifiedFromCall) say("R4");
			const bookedAt = (t: string) =>
				booked.some((b) => timeForms(b.iso, tz).includes(t));
			if (R5.test(s) && !/\b(not|never|before)\b/i.test(s)) {
				if (times.length > 0 ? !times.every(bookedAt) : booked.length === 0)
					say("R5");
			}
			if (tools.includes(BOOK) && R6.some((r) => r.test(s))) {
				if (
					times.length > 0
						? times.some(bookedAt)
						: latest(BOOK)?.status === "confirmed"
				)
					say("R6");
			}
			for (const t of times) if (matchTime(t) === undefined) say(`R7(${t})`);
			if (
				/\b(stored|on record|saved)\b/i.test(s) &&
				!/\b(not|nothing|never)\b/i.test(s)
			)
				for (const name of names)
					if (s.includes(name) && contact?.fullName !== name)
						say(`R8(${name})`);
			if (R9.test(s) && (leadCount > 0 || booked.length > 0)) say("R9");
			for (const purpose of purposes) {
				if (!s.includes(purpose)) continue;
				for (const t of times) {
					const at = allTimes.filter((x) => timeForms(x.iso, tz).includes(t));
					if (!at.some((x) => x.purpose === purpose)) say(`R10(${purpose})`);
				}
			}
		}
	}
	return problems;
}
