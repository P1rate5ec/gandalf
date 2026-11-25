/*
 * What the owner's pages may say of the follow-up clock and the delivery worker (F-02): a claim
 * only where a row was written that proves it. Pure: the rows and the time are given.
 */

export interface Beat {
	readonly last_ok_at: Date | null;
	readonly last_error_kind: string | null;
	readonly state: string | null;
	readonly updated_at: Date;
}
/** null: there is no row. */
export type ReadBeat = Beat | null | "unreadable";

export interface Said {
	readonly tone: "ok" | "warning";
	readonly text: string;
}

const MINUTE_MS = 60_000;
/** 10 minutes without a good pass. */
export const WARN_AFTER_MS = 600_000;
/** Longer than the longest wait after a failed pass: silent this long is not running. */
export const GONE_AFTER_MS = 900_000;
/** How far two computers' clocks may differ. */
export const SKEW_MS = 60_000;

const WHY: ReadonlyMap<string, string> = new Map([
	["switches_unreadable", " The switches could not be read."],
	["database", " The database did not answer."],
	["unexpected", " The run failed."],
]);

const warning = (text: string): Said => ({ tone: "warning", text });

function ago(ms: number): string {
	const minutes = Math.floor(ms / MINUTE_MS);
	if (minutes < 1) return "less than a minute ago";
	return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
}

/** Not a time, or a time too far ahead to be true. */
const ahead = (age: number): boolean => !(age >= -SKEW_MS);

export function clockWords(beat: ReadBeat, now: Date): Said {
	if (beat === "unreadable")
		return warning("Could not read when the clock last ran");
	if (beat === null) return warning("The clock is not running");
	const silent = now.getTime() - beat.updated_at.getTime();
	const since =
		beat.last_ok_at === null ? null : now.getTime() - beat.last_ok_at.getTime();
	if (ahead(silent) || (since !== null && ahead(since)))
		return warning(
			"Warning: the clock's time and this computer's time do not agree",
		);
	if (silent > GONE_AFTER_MS) return warning("The clock is not running");
	if (since === null)
		return warning("Warning: the clock has not finished a run yet");
	if (since <= WARN_AFTER_MS)
		return { tone: "ok", text: `Last ran ${ago(since)}` };
	const why = WHY.get(beat.last_error_kind ?? "");
	return warning(
		`Warning: last ran ${ago(since)}${why === undefined ? "" : `.${why}`}`,
	);
}

export type Sending = "off" | "on" | "not_known";

/**
 * What the delivery worker last recorded of itself. `off` does not expire: a worker that sends
 * records `on` first or refuses to start, and `off` never goes over `on`. An `on` that has gone silent is not known.
 */
export function sendingOf(beat: ReadBeat, now: Date): Sending {
	if (beat === null || beat === "unreadable") return "not_known";
	const age = now.getTime() - beat.updated_at.getTime();
	if (ahead(age)) return "not_known";
	if (beat.state === "off") return "off";
	return beat.state === "on" && age <= WARN_AFTER_MS ? "on" : "not_known";
}

const SENDING_WORDS: Readonly<Record<Sending, string>> = {
	off: "Test mode: nothing is sent",
	on: "Sending: on",
	not_known: "Sending: not known",
};
export const sendingWords = (sending: Sending): string =>
	SENDING_WORDS[sending];

export interface Running {
	readonly clock: Said;
	readonly sending: Sending;
}

/** When a real send was last attempted; null: never. */
export type LastAttempt = Date | null | "unreadable";

/** Within the heartbeat's window; a time ahead, or one that cannot be read, counts. */
function attemptedLately(last: LastAttempt, now: Date): boolean {
	if (last === null) return false;
	return (
		last === "unreadable" || !(now.getTime() - last.getTime() > WARN_AFTER_MS)
	);
}

/**
 * Both, for a page (`readRunning` in services/heartbeats.ts reads them). The worker's `off` is one
 * process's word about its own settings: it is not repeated beside an attempted send.
 */
export function runningOf(
	beats: { readonly clock: ReadBeat; readonly worker: ReadBeat },
	now: Date,
	last: LastAttempt = null,
): Running {
	const sending = sendingOf(beats.worker, now);
	return {
		clock: clockWords(beats.clock, now),
		sending:
			sending === "off" && attemptedLately(last, now) ? "not_known" : sending,
	};
}
