// D-030 round 3 on a real PostgreSQL server, through the database client the app uses (the
// bounded client of src/db: limits on every runtime connection, an error listener for each
// connection's whole life, a typed error for a connection the server ends).
//
// CAP-12 (CR2-1, OUT-1): when the server ends the owner alert's connection, at each point
//   (a) while it waits at its insert (its backend terminated),
//   (b) while its transaction sits idle because the event loop stalled (the client's
//       idle-in-transaction limit ends it),
//   (c) while it sits idle, by an operator's kill,
// nothing reaches the process as an uncaught exception or an unhandled rejection, the failure
// is logged by class, the capped caller is unaffected, and the next capped call writes the
// alert. And OUT-1 as the reviewer's R2-KILL-TX shows it: an ordinary service transaction
// whose backend is terminated ends in a typed error, not a crash.
//
// CAP-13 (item 4): with the alert stalled behind a lock another session holds, end() of the
// capped call resolves while the lock is still held, and the alert still waits.
//
// The stall in (b) and (c) blocks the event loop with a synchronous child process that waits
// for a condition on the server (tests/postgres/w2_r3c_stall_child.ts); its `timeout` only
// keeps a broken run from hanging the whole suite. Run only through `pnpm test:pg`.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import type { IdGenerator } from "../../src/adapters/ids/port.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { ScriptedLlmClient } from "../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../src/adapters/reply_judge/scripted.js";
import type { Database } from "../../src/db/client.js";
import {
	createDatabase,
	type DatabaseLimits,
	type ManagedDatabaseHandle,
} from "../../src/db/client.js";
import { tasks } from "../../src/db/schema.js";
import { createCallSession } from "../../src/receptionist/call_session.js";
import { isDatabaseUnavailable } from "../../src/receptionist/dependency_error.js";
import type {
	CallSession,
	SessionLogger,
} from "../../src/receptionist/types.js";
import { SPEND_CAP_ALERT_TITLES } from "../../src/services/spend_cap_alerts.js";
import { createPublicToolRegistry } from "../../src/tools/public/index.js";
import { START } from "../integration/services/support.js";
import { captureLogger } from "../support/db_edge.js";
import { loadLexicon, MemorySpool } from "../unit/receptionist/support.js";
import {
	captureSessionLogger,
	loadOwnerAlerts,
	processWatch,
	withOwnerAlerts,
} from "../unit/receptionist/w2_r3c_owner_alerts_support.js";
import { urlFor } from "./db_edge_support.js";
import { createScratchPg, type ScratchPg } from "./support.js";
import {
	type BusinessConfig,
	capConfig,
	grantRuntime,
	greetingPath,
	lockWaiters,
	sessionFactory,
	waitForLockWaiters,
	watch,
} from "./w2_r3b_pg_support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const DAY_MS = 86_400_000;
const CHILD = fileURLToPath(
	new URL("./w2_r3c_stall_child.ts", import.meta.url),
);
const config = capConfig(1, 50, 50);
const WITHHELD_TITLE = SPEND_CAP_ALERT_TITLES.withheld;

const alertsModule = await loadOwnerAlerts();
let scratch: ScratchPg;
const handles: ManagedDatabaseHandle[] = [];
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});
afterAll(async () => {
	for (const handle of handles.splice(0))
		await handle.close().catch(() => undefined);
	await scratch?.drop();
});

/** The app's own database client, as the runtime role, on the scratch database. */
async function runtimeDb(
	limits: Partial<DatabaseLimits>,
	logger: ReturnType<typeof captureLogger>["logger"],
): Promise<ManagedDatabaseHandle> {
	const url = new URL(urlFor(scratch.database));
	url.searchParams.set("options", `-c role=${scratch.runtime_role}`);
	const handle = await createDatabase({
		connectionString: url.toString(),
		limits,
		logger,
		poolMax: 6,
	});
	handles.push(handle);
	return handle;
}

async function withheldAlerts(
	handle: ManagedDatabaseHandle,
	at: Date,
): Promise<number> {
	const rows = await handle.db
		.select()
		.from(tasks)
		.where(
			and(
				eq(tasks.title, WITHHELD_TITLE),
				gt(tasks.createdAt, new Date(at.getTime() - DAY_MS)),
				lt(tasks.createdAt, new Date(at.getTime() + DAY_MS)),
			),
		);
	return rows.length;
}

/** The ids the sessions use; armed, the next id taken inside a transaction runs the stall child. */
function stallingIds(
	mode: "wait" | "terminate",
	after: number,
): {
	ids: IdGenerator;
	arm(): void;
	readonly outcomes: (number | null)[];
} {
	// Each test starts its ids past the others' (one scratch database for the file).
	const inner = new SequentialIdGenerator(after);
	let armed = false;
	const outcomes: (number | null)[] = [];
	return {
		ids: {
			uuid: () => {
				if (armed) {
					const run = spawnSync(
						process.execPath,
						[CHILD, mode, scratch.database],
						{ env: process.env, stdio: "ignore", timeout: 30_000 },
					);
					outcomes.push(run.status);
					// 2: not inside the alert's transaction; stay armed for the next id.
					if (run.status !== 2) armed = false;
				}
				return inner.uuid();
			},
		},
		arm: () => {
			armed = true;
		},
		outcomes,
	};
}

/** The cases where the server ends the alert's connection. */
describe("CAP-12 (CR2-1) the server ends the owner alert's connection; nothing reaches the process", () => {
	test("CAP-12 (a) while the alert waits at its insert its backend is terminated: no uncaught error, logged by class, the caller unaffected, the next capped call writes the alert", async () => {
		const clock = new ManualClock(new Date(START.getTime() + 600 * DAY_MS));
		const dbLog = captureLogger();
		const handle = await runtimeDb({}, dbLog.logger);
		const log = captureSessionLogger();
		const newSession = sessionFactory("w2r3c-a", { logger: log.logger });
		const holder = await scratch.client("owner");
		let holding = false;
		const watched = processWatch();
		try {
			const w = newSession(handle.db, clock, config, null);
			expect(await greetingPath(w)).toBe("model");
			await w.end("caller_hangup");
			await holder.query("begin");
			holding = true;
			await holder.query("lock table tasks in exclusive mode");
			const x = newSession(handle.db, clock, config, null);
			const xPath = await greetingPath(x);
			const xDone = watch(
				x.end("caller_hangup").then(() => newSession.drain()),
			);
			const [xPid] = await waitForLockWaiters(
				scratch,
				1,
				xDone.promise,
				"X's alert",
			);
			await scratch.admin("select pg_terminate_backend($1)", [xPid]);
			await xDone.promise;
			await holder.query("rollback");
			holding = false;
			expect(xPath).toBe("capped");
			expect(await withheldAlerts(handle, clock.now())).toBe(0);
			expectLoggedByClass(log.entries);
			await theNextCappedCallWritesIt(newSession, handle, clock);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
		} finally {
			watched.stop();
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
		}
	});

	test.each([
		[
			"b",
			"wait",
			"its transaction sits idle while the event loop is stalled, and the client's idle-in-transaction limit ends it",
		],
		[
			"c",
			"terminate",
			"its transaction sits idle while the event loop is stalled, and an operator terminates its backend",
		],
	] as const)(
		"CAP-12 (%s) %s: %s; no uncaught error, logged by class, the caller unaffected, the next capped call writes the alert",
		async (label, mode, _what) => {
			const clock = new ManualClock(
				new Date(START.getTime() + (label === "b" ? 620 : 640) * DAY_MS),
			);
			const dbLog = captureLogger();
			// The client's own limit (the alert sets none of its own), well above one child
			// start, so only the alert's stalled transaction outlives it.
			const handle = await runtimeDb(
				{ idleInTransactionTimeoutMs: 2_000 },
				dbLog.logger,
			);
			const log = captureSessionLogger();
			const stall = stallingIds(mode, label === "b" ? 100_000 : 200_000);
			const newSession = stallingSessions(
				`w2r3c-${label}`,
				stall.ids,
				log.logger,
			);
			const holder = await scratch.client("owner");
			let holding = false;
			const watched = processWatch();
			try {
				const w = newSession(handle.db, clock, config, null);
				expect(await greetingPath(w)).toBe("model");
				await w.end("caller_hangup");
				// The alert is held at its look-up (the table locked even against reads) until
				// X's greeting is over, so the stall that follows meets no statement of the
				// caller's own: it shows what the alert's connection does to the process.
				await holder.query("begin");
				holding = true;
				await holder.query("lock table tasks in access exclusive mode");
				const x = newSession(handle.db, clock, config, null);
				const xPath = await greetingPath(x);
				await waitForLockWaiters(
					scratch,
					1,
					new Promise<never>(() => {}),
					"X's alert",
				);
				stall.arm();
				await holder.query("commit");
				holding = false;
				await x.end("caller_hangup");
				await newSession.drain();
				expect(
					stall.outcomes.at(-1),
					"the stall ran inside the alert's transaction",
				).toBe(0);
				expect(xPath).toBe("capped");
				expect(await withheldAlerts(handle, clock.now())).toBe(0);
				expectLoggedByClass(log.entries);
				await theNextCappedCallWritesIt(newSession, handle, clock);
				expect(watched.uncaught).toEqual([]);
				expect(watched.unhandled).toEqual([]);
			} finally {
				watched.stop();
				if (holding) await holder.query("rollback").catch(() => {});
				await holder.end().catch(() => {});
			}
		},
	);

	test("CAP-12 OUT-1 pin (the database lane's guarantee, kept honest for the call path): a service transaction whose backend is terminated while it waits ends in a typed error, not a crash", async () => {
		const handle = await runtimeDb({}, captureLogger().logger);
		const holder = await scratch.client("owner");
		let holding = false;
		const watched = processWatch();
		try {
			await holder.query("begin");
			holding = true;
			await holder.query("lock table tasks in exclusive mode");
			const tx = watch(
				handle.db
					.transaction(async (t) => {
						await t.execute(sql`select 1`);
						await t.execute(
							sql`insert into tasks (id, kind, title) values ('00000000-0000-4000-8000-0000000000ff', 'follow_up', 'w2r3c out-1')`,
						);
					})
					.then(
						() => undefined as unknown,
						(error: unknown) => error,
					),
			);
			const [pid] = await waitForLockWaiters(
				scratch,
				1,
				tx.promise,
				"the transaction",
			);
			await scratch.admin("select pg_terminate_backend($1)", [pid]);
			const error = await tx.promise;
			expect(error).toBeInstanceOf(Error);
			expect(isDatabaseUnavailable(error)).toBe(true);
			expect(watched.uncaught).toEqual([]);
			expect(watched.unhandled).toEqual([]);
		} finally {
			watched.stop();
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
		}
	});
});

describe("CAP-13 (item 4) on PostgreSQL: end() never waits on the alert", () => {
	test("CAP-13 with the alert stalled behind a lock another session holds, end() of the capped call resolves while the lock is still held and the alert still waits; after release the drain sees exactly one alert", async () => {
		const clock = new ManualClock(new Date(START.getTime() + 660 * DAY_MS));
		// Client limits far beyond this test, so no bound of the client ends the wait.
		const handle = await runtimeDb(
			{
				statementTimeoutMs: 60_000,
				lockTimeoutMs: 59_000,
				readDeadlineMs: 120_000,
				idleInTransactionTimeoutMs: 600_000,
				maintenanceTimeoutMs: 120_000,
			},
			captureLogger().logger,
		);
		const newSession = stallingSessions(
			"w2r3c-end",
			stallingIds("wait", 300_000).ids,
			captureSessionLogger().logger,
		);
		const holder = await scratch.client("owner");
		let holding = false;
		try {
			const w = newSession(handle.db, clock, config, null);
			expect(await greetingPath(w)).toBe("model");
			await w.end("caller_hangup");
			await holder.query("begin");
			holding = true;
			await holder.query("lock table tasks in exclusive mode");
			const x = newSession(handle.db, clock, config, null);
			expect(await greetingPath(x)).toBe("capped");
			const [xPid] = await waitForLockWaiters(
				scratch,
				1,
				newSession.drain(),
				"X's alert",
			);
			await x.end("caller_hangup");
			// end() is done; the lock is still held and X's alert still waits behind it.
			expect(holding).toBe(true);
			expect(await lockWaiters(scratch)).toEqual([xPid]);
			expect(alertsModule, "the drain seam").toBeDefined();
			expect(newSession.alerts?.in_flight).toBe(1);
			await holder.query("commit");
			holding = false;
			await newSession.drain();
			expect(await withheldAlerts(handle, clock.now())).toBe(1);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await settleAll(newSession.drain());
		}
	});
});

/** The alert's failure is logged with its event and error class, never a message. */
function expectLoggedByClass(
	entries: { fields: Record<string, unknown>; message: string }[],
): void {
	const failed = entries.filter(
		(e) => e.fields.event === "spend_cap_alert_failed",
	);
	expect(failed.length).toBeGreaterThan(0);
	for (const e of failed) {
		expect(typeof e.fields.error_class).toBe("string");
		expect(e.fields.error_class).not.toBe("");
		expect(Object.keys(e.fields).sort()).not.toContain("error_message");
	}
}

async function theNextCappedCallWritesIt(
	newSession: ((
		db: Database,
		clock: ManualClock,
		cfg: BusinessConfig,
		from: string | null,
	) => CallSession) & { drain(): Promise<void> },
	handle: ManagedDatabaseHandle,
	clock: ManualClock,
): Promise<void> {
	const z = newSession(handle.db, clock, config, null);
	expect(await greetingPath(z)).toBe("capped");
	await z.end("caller_hangup");
	await newSession.drain();
	expect(await withheldAlerts(handle, clock.now())).toBe(1);
}

/** As sessionFactory (w2_r3b_pg_support.ts), with the given ids (the stall lives in them). */
function stallingSessions(
	prefix: string,
	ids: IdGenerator,
	logger: SessionLogger,
) {
	const alerts = alertsModule?.createOwnerAlerts({ logger });
	const lexicon = loadLexicon();
	let n = 0;
	const make = (
		db: Database,
		clock: ManualClock,
		cfg: BusinessConfig,
		from: string | null,
	): CallSession => {
		n += 1;
		return createCallSession(
			withOwnerAlerts(
				{
					services: { db, clock, ids, config: cfg },
					llm: new ScriptedLlmClient([]),
					registry: createPublicToolRegistry(),
					lexicon,
					spool: new MemorySpool(),
					monotonic_ms: () => 0,
					llm_timeout_ms: 2_000,
					reply_judge: new ScriptedReplyJudge([]),
					reply_judge_timeout_ms: 1_500,
					logger,
				},
				alerts,
			),
			{
				provider: "sim",
				provider_call_id: `${prefix}-${n}`,
				from_e164: from,
				to_e164: null,
				is_simulated: false,
			},
		);
	};
	return Object.assign(make, {
		alerts,
		drain: async (): Promise<void> => {
			await alerts?.drain();
		},
	});
}

async function settleAll(p: Promise<unknown>): Promise<void> {
	await p.then(
		() => undefined,
		() => undefined,
	);
}
