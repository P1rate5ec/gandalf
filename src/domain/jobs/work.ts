import { redactCardNumbers } from "../safety/index.js";

/*
 * A job's checklist and the time worked on it (lane jobsched, D-185, D-186). Pure: no clock, no
 * database. Times are instants (UTC inside); the business's zone is used only where the owner
 * types or reads a wall time.
 */

/** The longest checklist line kept. */
export const CHECKLIST_LABEL_MAX = 200;
/** The most lines one job's checklist (or one job type's template) holds. */
export const CHECKLIST_ITEMS_MAX = 100;
/** Who may be clocked in: the owner only, until a crew or staff record exists (FL-392). */
export const TIME_WORKERS = ["owner"] as const;
export type TimeWorker = (typeof TIME_WORKERS)[number];
/** A phone's own time for a tick or a clock may be this far ahead of the computer's (clock drift). */
export const AHEAD_MS = 2 * 60 * 1000;
/** A clock in sent later (from the phone's queue) may be this old: as long as a replay key is kept. */
export const CLOCK_IN_BACK_MS = 7 * 24 * 60 * 60 * 1000;

/** Any control character, a line break and a tab included: a checklist line is one line. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find them
const CONTROL = /[\u0000-\u001f\u007f]/;

export type CleanLabel =
	| { readonly ok: true; readonly label: string }
	| { readonly ok: false; readonly code: "empty" | "too_long" | "bad_words" };

/** A checklist line as kept: trimmed, one line, no card number (invariant 6). */
export function cleanChecklistLabel(words: string): CleanLabel {
	const label = words.trim();
	if (label.length === 0) return { ok: false, code: "empty" };
	if (label.length > CHECKLIST_LABEL_MAX)
		return { ok: false, code: "too_long" };
	if (CONTROL.test(label) || redactCardNumbers(label).redactions > 0)
		return { ok: false, code: "bad_words" };
	return { ok: true, label };
}

export interface Stretch {
	readonly started_at: Date;
	readonly ended_at: Date | null;
}

/** Whole seconds of one closed stretch; null while its clock runs. */
export const stretchSeconds = (s: Stretch): number | null =>
	s.ended_at === null
		? null
		: Math.max(
				0,
				Math.floor((s.ended_at.getTime() - s.started_at.getTime()) / 1000),
			);

/** The seconds worked: the closed stretches added up. A running one is not counted until it ends. */
export const secondsWorked = (stretches: readonly Stretch[]): number =>
	stretches.reduce((sum, s) => sum + (stretchSeconds(s) ?? 0), 0);

/** "1 h 30 min", "45 min": whole minutes, rounded down. */
export function durationWords(seconds: number): string {
	const minutes = Math.floor(Math.max(0, seconds) / 60);
	const hours = Math.floor(minutes / 60);
	return hours === 0 ? `${minutes} min` : `${hours} h ${minutes % 60} min`;
}

const LOCAL_MINUTE = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The instant of a wall time the owner typed in the business's zone ("2030-01-07 10:05"). Null
 * for anything else, for a day that does not exist, and for a time the clocks skip. A time the
 * clocks repeat is the earlier one.
 */
export function parseLocalMinute(words: string, timezone: string): Date | null {
	const m = LOCAL_MINUTE.exec(words.trim());
	if (m === null) return null;
	const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = m
		.slice(1)
		.map(Number);
	try {
		const zoned = Temporal.ZonedDateTime.from(
			{ timeZone: timezone, year, month, day, hour, minute },
			{ overflow: "reject", disambiguation: "earlier" },
		);
		if (zoned.hour !== hour || zoned.minute !== minute) return null;
		return new Date(zoned.epochMilliseconds);
	} catch {
		return null;
	}
}

/** An instant as that wall time, to the minute: what `parseLocalMinute` reads back. */
export function wallMinute(at: Date, timezone: string): string {
	const z = Temporal.Instant.fromEpochMilliseconds(
		at.getTime(),
	).toZonedDateTimeISO(timezone);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${z.year}-${two(z.month)}-${two(z.day)} ${two(z.hour)}:${two(z.minute)}`;
}
