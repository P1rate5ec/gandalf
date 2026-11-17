import type { SessionLogger } from "./types.js";

/**
 * D-030 round 3 (re-review of round 2, item 4; CR2-3): the owner alerts in flight, one tracker
 * per process (the brain app's). A call starts its alert here and never waits for it: `end()`
 * resolves on the call's own finish alone. The process waits for the alerts in two places:
 *
 * - `drain()`: resolves once every alert in flight has settled (written, skipped or failed),
 *   looping until nothing is in flight; never rejects; arms no timer.
 * - `close()`, at app close after the live calls have ended: refuses every new alert, returns at
 *   once when nothing is in flight, otherwise waits for the drain or for `wait(close_bound_ms)`,
 *   whichever comes first, and then abandons the rest. An abandoned alert issues no further
 *   statement of its own: each alert checks its `abandoned` flag before each statement it
 *   issues (src/services/spend_cap_alerts.ts). Never rejects.
 *
 * No alert arms a limit of its own: the database client's limits bound every statement
 * (docs/database_roles.md, `DATABASE_*_MS`); the close bound only stops the process waiting.
 */

/** What an alert reads before each statement it issues. */
export interface OwnerAlertSignal {
	readonly abandoned: boolean;
}

export type OwnerAlertJob = (signal: OwnerAlertSignal) => Promise<void>;

export interface OwnerAlerts {
	drain(): Promise<void>;
	close(): Promise<void>;
	readonly in_flight: number;
	/** Starts `job` and tracks it; false (nothing started) once `close()` was called. */
	start(job: OwnerAlertJob): boolean;
}

export interface OwnerAlertsOptions {
	/** How long close() waits for alerts in flight before it abandons them. */
	readonly close_bound_ms?: number;
	/** The wait close() uses for that bound; default a real, unref'd timer. */
	readonly wait?: (ms: number) => Promise<void>;
	/** Where an alert that failed outside its own handling is logged (event and class only). */
	readonly logger?: SessionLogger;
}

/** The default bound on close(): long enough for one bounded statement, short for a shutdown. */
export const DEFAULT_OWNER_ALERTS_CLOSE_BOUND_MS = 5_000;

/** A real timer that never keeps the process alive. */
function realWait(ms: number): Promise<void> {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref?.();
	});
}

function errorClass(error: unknown): string {
	return error instanceof Error ? error.constructor.name : typeof error;
}

interface Entry {
	readonly signal: { abandoned: boolean };
	settled: Promise<void>;
}

export function createOwnerAlerts(
	options: OwnerAlertsOptions = {},
): OwnerAlerts {
	const bound =
		typeof options.close_bound_ms === "number" &&
		Number.isFinite(options.close_bound_ms) &&
		options.close_bound_ms >= 0
			? options.close_bound_ms
			: DEFAULT_OWNER_ALERTS_CLOSE_BOUND_MS;
	const wait = options.wait ?? realWait;
	const { logger } = options;
	const inFlight = new Set<Entry>();
	let closed = false;
	let closing: Promise<void> | undefined;

	const logFailure = (error: unknown): void => {
		try {
			logger?.warn(
				{ event: "owner_alert_failed", error_class: errorClass(error) },
				"an owner alert failed",
			);
		} catch {
			// a failing logger never breaks anything
		}
	};

	const drain = async (): Promise<void> => {
		while (inFlight.size > 0)
			await Promise.all([...inFlight].map((entry) => entry.settled));
	};

	const doClose = async (): Promise<void> => {
		closed = true;
		if (inFlight.size === 0) return;
		let bounded: Promise<void>;
		try {
			bounded = Promise.resolve(wait(bound)).then(
				() => undefined,
				() => undefined,
			);
		} catch {
			bounded = Promise.resolve();
		}
		await Promise.race([drain(), bounded]);
		// The rest is abandoned: it issues no further statement, and nobody waits for it.
		for (const entry of inFlight) entry.signal.abandoned = true;
		inFlight.clear();
	};

	return {
		get in_flight() {
			return inFlight.size;
		},
		start(job) {
			if (closed) return false;
			const entry: Entry = {
				signal: { abandoned: false },
				settled: Promise.resolve(),
			};
			let run: Promise<void>;
			try {
				run = Promise.resolve(job(entry.signal));
			} catch (error) {
				run = Promise.reject(error);
			}
			entry.settled = run
				.then(() => undefined, logFailure)
				.finally(() => {
					inFlight.delete(entry);
				});
			inFlight.add(entry);
			return true;
		},
		drain,
		close() {
			closing ??= doClose();
			return closing;
		},
	};
}
