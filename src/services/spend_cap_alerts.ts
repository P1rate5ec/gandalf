import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { tasks } from "../db/schema.js";
import type { TaskKind } from "../domain/shared/enums.js";
import {
	SPEND_CAP_LIMIT_KEYS,
	type SpendCap,
} from "../domain/spend_caps/index.js";
import { recordAudit } from "./audit.js";
import type { ServiceDeps } from "./deps.js";
import { SPEND_CAP_WINDOW_MS } from "./spend_caps.js";
import { PRIORITY_NORMAL } from "./tasks.js";

/**
 * D-030 (SEC-2, SEC-3): the first time a cap trips in a rolling 24-hour window (UTC), the owner
 * gets one task saying which cap. The task is linked to no call, carries no caller's number in
 * any form, and is not a callback. "First in the window" means: no alert task for that cap was
 * created in the 24 hours before this call's start (strictly), so a trip exactly 24 hours after
 * the last alert raises a new one.
 *
 * Exactly one, also under concurrency on PostgreSQL, and never a queue (D-030 round 2, CR-3):
 * the look-up and the insert run in one read-committed transaction that first TRIES a
 * transaction-scoped advisory lock per cap (`pg_try_advisory_xact_lock`, which never waits). If
 * another call holds it, that call is writing the alert: this one writes none, remembers
 * nothing, and returns at once. A holder that fails without writing (its transaction aborts or
 * is cancelled) releases the lock with its transaction, and the next capped call writes the
 * alert. A writer that gets the lock after another committed sees that task: the lock is
 * released only after the commit is visible, and each read-committed statement takes a fresh
 * snapshot. No schema change is needed; both advisory-lock functions are executable by PUBLIC,
 * so the runtime role can take them (docs/database_roles.md).
 *
 * D-030 round 3 (CR2-1): the alert arms no limit of its own. The database client bounds every
 * statement of it (connect, statement, lock, read deadline and idle-in-transaction limits,
 * src/db and docs/database_roles.md), and turns a connection the server ends into a typed
 * error; the caller logs that by class and swallows it, and the next capped call writes the
 * alert. Before each statement it issues, the alert reads `signal.abandoned` and stops (the
 * process is closing, src/receptionist/owner_alerts.ts).
 */

export const SPEND_CAP_ALERT_KIND: TaskKind = "follow_up";

/** Each title names exactly one cap. */
export const SPEND_CAP_ALERT_TITLES = Object.freeze({
	per_day: "Call limit reached: shared daily cap",
	withheld: "Call limit reached: withheld caller-ID daily cap",
	per_number: "Call limit reached: per-number daily cap",
	web_chat: "Call limit reached: website chat daily cap",
} as const satisfies Record<SpendCap, string>);

const BUCKET_TEXT = Object.freeze({
	per_day: "calls with a caller ID, from every number together",
	withheld: "calls whose caller ID was withheld, missing or unreadable",
	per_number: "calls from one single caller ID",
	web_chat: "chats on the website",
} as const satisfies Record<SpendCap, string>);

/** Thrown when an alert's process abandoned it: it issues no further statement. */
export class SpendCapAlertAbandoned extends Error {
	constructor() {
		super("the owner alert was abandoned at close");
		this.name = "SpendCapAlertAbandoned";
	}
}

/** What the alert reads before each statement: true once its process abandoned it. */
export interface SpendCapAlertSignal {
	readonly abandoned: boolean;
}

const NEVER_ABANDONED: SpendCapAlertSignal = Object.freeze({
	abandoned: false,
});

/** Advisory-lock keys (two int4 form): a namespace for this lock and one key per cap. */
const LOCK_NAMESPACE = 0x4e43_4150; // "NCAP"
const LOCK_KEYS = Object.freeze({
	per_number: 1,
	per_day: 2,
	withheld: 3,
	web_chat: 4,
} as const satisfies Record<SpendCap, number>);

function alertBody(cap: SpendCap): string {
	return [
		`A call limit was reached: ${BUCKET_TEXT[cap]} (limits.${SPEND_CAP_LIMIT_KEYS[cap]}, counted over the last 24 hours).`,
		"Further calls in that group are answered on the scripted message-taking line, without the AI model, until the count falls below the limit.",
		"This alert is raised at most once per 24 hours for this limit. Unusual volume may be a flood or misuse; check the call log.",
	].join(" ");
}

export function isSpendCap(value: unknown): value is SpendCap {
	return (
		typeof value === "string" && Object.hasOwn(SPEND_CAP_ALERT_TITLES, value)
	);
}

export interface SpendCapAlertResult {
	raised: boolean;
	/** Why none was raised: one exists in the window, or another call holds the lock. */
	skipped?: "exists" | "busy";
	task_id?: string;
}

/**
 * Raises the owner alert for `cap` unless one was raised in the window. `started_at` is the
 * tripping call's start: the window's end and the task's creation time.
 */
export async function raiseSpendCapAlert(
	deps: ServiceDeps,
	input: { cap: SpendCap; started_at: Date },
	signal: SpendCapAlertSignal = NEVER_ABANDONED,
): Promise<SpendCapAlertResult> {
	const go = (): void => {
		if (signal.abandoned) throw new SpendCapAlertAbandoned();
	};
	const { cap } = input;
	if (!isSpendCap(cap)) throw new RangeError("unknown spend cap");
	const startedAtMs = input.started_at.getTime();
	if (!Number.isFinite(startedAtMs))
		throw new RangeError("the call's start time is not a valid time");
	const createdAt = new Date(startedAtMs);
	const since = new Date(startedAtMs - SPEND_CAP_WINDOW_MS);
	const title = SPEND_CAP_ALERT_TITLES[cap];
	go();
	return deps.db.transaction(
		async (tx) => {
			go();
			const locked = await tx.execute(
				sql`select pg_try_advisory_xact_lock(${LOCK_NAMESPACE}::int4, ${LOCK_KEYS[cap]}::int4) as acquired`,
			);
			// Held by another call, which is writing the alert: never wait, never queue.
			if (locked.rows[0]?.acquired !== true)
				return { raised: false, skipped: "busy" };
			// No upper bound: an alert written by a call that started later still counts.
			go();
			const [existing] = await tx
				.select({ id: tasks.id })
				.from(tasks)
				.where(
					and(
						eq(tasks.kind, SPEND_CAP_ALERT_KIND),
						eq(tasks.title, title),
						isNull(tasks.callId),
						gt(tasks.createdAt, since),
					),
				)
				.limit(1);
			if (existing !== undefined) return { raised: false, skipped: "exists" };
			const task_id = deps.ids.uuid();
			go();
			await tx.insert(tasks).values({
				id: task_id,
				kind: SPEND_CAP_ALERT_KIND,
				title,
				body: alertBody(cap),
				priority: PRIORITY_NORMAL,
				dueAt: null,
				callId: null,
				contactId: null,
				leadId: null,
				createdAt,
				updatedAt: createdAt,
			});
			go();
			await recordAudit(tx, {
				actor_type: "system",
				action: "task_created",
				entity_type: "task",
				entity_id: task_id,
				call_id: null,
				data: { kind: SPEND_CAP_ALERT_KIND, cap },
				at: deps.clock.now(),
			});
			// CR3-1: abandoned during its last statement: throwing here rolls the transaction back,
			// so neither the task nor its audit row is committed after close began.
			go();
			return { raised: true, task_id };
		},
		{ isolationLevel: "read committed" },
	);
}
