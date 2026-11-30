import { zonedAt } from "../scheduling/zone.js";
import type { NoteRecords, VisitStep } from "./records.js";

/* What came of a call: its visits, each once and with its last time, and how it ended. */

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
] as const;

/** "Thu 10 Jan 10:00" in the business's own time. */
function timeOf(starts_at: Date, timezone: string): string {
	const local = zonedAt(starts_at, timezone);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${DAYS[local.dayOfWeek - 1]} ${local.day} ${MONTHS[local.month - 1]} ${two(local.hour)}:${two(local.minute)}`;
}

const NO_ZONE = "(time zone not set)";
const WORDS = {
	booked: { at: "Booked", without: "Booked a visit" },
	moved: { at: "Moved to", without: "Moved a visit" },
	cancelled: {
		at: "Cancelled the visit of",
		without: "Cancelled a visit",
	},
} as const;

interface Visit {
	readonly kind: keyof typeof WORDS;
	id: string;
	starts_at: Date;
}

/** A visit moved again on this call is said once, with its last time. */
function visitsOf(steps: readonly VisitStep[]): Visit[] {
	const visits: Visit[] = [];
	for (const { kind, appointment_id: id, from_id, starts_at } of steps) {
		if (kind === "change_requested") continue;
		const was =
			kind === "moved" && from_id !== null
				? visits.findLast((v) => v.kind !== "cancelled" && v.id === from_id)
				: undefined;
		if (was === undefined) visits.push({ kind, id, starts_at });
		else Object.assign(was, { id, starts_at });
	}
	return visits;
}

const ENDINGS: ReadonlyMap<string, string> = new Map([
	["voicemail", "Went to voicemail."],
	...["limit_reached", "provider_failure", "internal_failure"].map(
		(reason) => [reason, "The call ended early."] as const,
	),
]);

export function outcomesOf(records: NoteRecords): string[] {
	const { visits, timezone, transferred, call } = records;
	const ending = ENDINGS.get(call.end_reason ?? "");
	return [
		...visitsOf(visits).map(({ kind, starts_at }) =>
			timezone === null
				? `${WORDS[kind].without} ${NO_ZONE}.`
				: `${WORDS[kind].at} ${timeOf(starts_at, timezone)}.`,
		),
		...(visits.some((step) => step.kind === "change_requested")
			? ["Asked to change a visit."]
			: []),
		...(transferred ? ["Put through to a person."] : []),
		...(ending === undefined ? [] : [ending]),
	];
}
