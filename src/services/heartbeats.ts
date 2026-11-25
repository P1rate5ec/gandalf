import { gt, max, ne } from "drizzle-orm";
import { carrierDeliveries } from "../db/schema_carrier.js";
import {
	type BeatErrorKind,
	processHeartbeats,
	type WorkerState,
} from "../db/schema_heartbeats.js";
import {
	type Beat,
	type LastAttempt,
	type ReadBeat,
	type Running,
	runningOf,
} from "../domain/heartbeat/words.js";
import type { ServiceDeps } from "./deps.js";

/*
 * The two rows of process_heartbeats, written and read (F-02). Every write is one statement, so
 * two writers at once never read an old word and put it back. Who may write which row is the
 * database's rule (src/db/schema_heartbeats.ts).
 */

export type BeatResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly kind: BeatErrorKind };

/** A bad run keeps the last good one's time; a start says nothing of either. */
function ranAt(now: Date, result: BeatResult | undefined) {
	if (result === undefined) return {};
	return result.ok
		? { lastOkAt: now, lastErrorKind: null }
		: { lastErrorKind: result.kind };
}

async function writeClock(
	deps: ServiceDeps,
	result: BeatResult | undefined,
): Promise<void> {
	const now = deps.clock.now();
	const set = { ...ranAt(now, result), updatedAt: now };
	await deps.db
		.insert(processHeartbeats)
		.values({ name: "follow_up_clock", ...set })
		.onConflictDoUpdate({ target: processHeartbeats.name, set });
}

/** The clock has started; what its last run said stays. */
export function touchClock(deps: ServiceDeps): Promise<void> {
	return writeClock(deps, undefined);
}

export function recordClock(
	deps: ServiceDeps,
	result: BeatResult,
): Promise<void> {
	return writeClock(deps, result);
}

/**
 * The delivery worker's word about itself; no result: it is starting. `off` never goes over
 * `on`, however old: a silent sender is not a stopped one. The way back is the owner role's, who
 * deletes the row with every sending program stopped (docs/runbooks/operations.md, section 12).
 */
export async function recordWorker(
	deps: ServiceDeps,
	state: WorkerState,
	result?: BeatResult,
): Promise<void> {
	const now = deps.clock.now();
	const set = { ...ranAt(now, result), state, updatedAt: now };
	await deps.db
		.insert(processHeartbeats)
		.values({ name: "delivery_worker", ...set })
		.onConflictDoUpdate({
			target: processHeartbeats.name,
			set,
			...(state === "off"
				? { setWhere: ne(processHeartbeats.state, "on") }
				: {}),
		});
}

/** Never throws: a page opens and claims nothing when the table cannot be read. */
export async function readBeats(
	deps: ServiceDeps,
): Promise<{ clock: ReadBeat; worker: ReadBeat }> {
	try {
		const rows = await deps.db.select().from(processHeartbeats);
		const beat = (name: string): Beat | null => {
			const row = rows.find((one) => one.name === name);
			return row === undefined
				? null
				: {
						last_ok_at: row.lastOkAt,
						last_error_kind: row.lastErrorKind,
						state: row.state,
						updated_at: row.updatedAt,
					};
		};
		return { clock: beat("follow_up_clock"), worker: beat("delivery_worker") };
	} catch {
		return { clock: "unreadable", worker: "unreadable" };
	}
}

/** When a real send was last attempted, the worker's or `pnpm carrier`'s; never throws. */
async function lastAttempt(deps: ServiceDeps): Promise<LastAttempt> {
	try {
		// Written before the provider is asked (services/delivery/ledger.ts).
		const [row] = await deps.db
			.select({ at: max(carrierDeliveries.updatedAt) })
			.from(carrierDeliveries)
			.where(gt(carrierDeliveries.attempts, 0));
		return row?.at ?? null;
	} catch {
		return "unreadable";
	}
}

/** What a page says of both. The attempts are read after the word: a sender records `on` first. */
export async function readRunning(
	deps: ServiceDeps,
	now: Date,
): Promise<Running> {
	const beats = await readBeats(deps);
	return runningOf(beats, now, await lastAttempt(deps));
}
