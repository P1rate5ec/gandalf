// F-01: records for the note's tests. Fictional names and numbers; cards are published test numbers.
import { callNoteOf, noteText } from "../../../src/domain/call_note/note.js";
import type {
	DetailsAction,
	NoteRecords,
	VisitStep,
} from "../../../src/domain/call_note/records.js";

export const LINE = "+14165550199";
export const T0 = new Date("2030-01-07T14:50:00.000Z");
export const T1 = new Date("2030-01-07T14:51:00.000Z");
export const T2 = new Date("2030-01-07T14:52:00.000Z");
export const T3 = new Date("2030-01-07T14:53:00.000Z");
/** 10:00 in Toronto, in winter. */
export const THU_10 = new Date("2030-01-10T15:00:00.000Z");
export const FRI_11 = new Date("2030-01-11T15:00:00.000Z");
export const CARD_LAST = { any: true, undated: false, last_at: T2 };

export type Over = Partial<Omit<NoteRecords, "call" | "waiting">> & {
	call?: Partial<NoteRecords["call"]>;
	waiting?: Partial<NoteRecords["waiting"]>;
};

/** A quiet phone call that ended: the caller spoke, gave nothing and asked for nothing. */
export function rec(over: Over = {}): NoteRecords {
	const { call, waiting, ...rest } = over;
	return {
		call: {
			sort: "phone",
			ended_at: T3,
			end_reason: "caller_hangup",
			from_e164: LINE,
			urgent: false,
			simulated: false,
			seeded: false,
			...call,
		},
		erased: false,
		caller_heard: true,
		details: [],
		unverified_fields: [],
		card: { any: false, undated: false, last_at: null },
		lead_kinds: [],
		job_types: [],
		products: [],
		task_kinds: [],
		visits: [],
		transferred: false,
		waiting: {
			open_tasks: [],
			alert: false,
			messages: 0,
			product_requests: 0,
			...waiting,
		},
		services: [],
		timezone: "America/Toronto",
		...rest,
	};
}

/** One save of details, read back, agreed to and committed. */
export const saved = (over: Partial<DetailsAction> = {}): DetailsAction => ({
	status: "confirmed",
	committed: true,
	rejected_by_caller: false,
	phone_withdrawn: false,
	created_at: T0,
	resolved_at: T1,
	...over,
});
/** The same, never agreed to. */
export const proposed = (over: Partial<DetailsAction> = {}): DetailsAction =>
	saved({ status: "expired", committed: false, ...over });

const step =
	(kind: VisitStep["kind"]) =>
	(
		starts_at: Date,
		appointment_id = "a",
		from_id: string | null = null,
	): VisitStep => ({ kind, appointment_id, from_id, starts_at });
export const booked = step("booked");
export const moved = step("moved");
export const cancelled = step("cancelled");
export const changeRequested = step("change_requested");

export function lines(over: Over = {}): readonly string[] {
	const note = callNoteOf(rec(over));
	if (note.state !== "note") throw new Error(`no note: ${note.state}`);
	return note.lines;
}
export const first = (over: Over = {}): string => lines(over)[0] ?? "";
export const last = (over: Over = {}): string => lines(over).at(-1) ?? "";
/** Every line, joined; the text's own cut is another test's. */
export const text = (over: Over = {}): string => lines(over).join(" ");
export const sentText = (over: Over = {}): string =>
	noteText(callNoteOf(rec(over))) ?? "";
