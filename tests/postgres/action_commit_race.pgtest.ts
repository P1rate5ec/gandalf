import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { confirmAndRun } from "../../src/services/action_commit.js";
import { appendTurn, startCall } from "../../src/services/calls.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import {
	noteReadBackSpoken,
	propose,
} from "../../src/services/pending_actions.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Task 6 (K-06, review focus 3): two confirmations of one action on two server
// sessions really interleave here, which PGlite's single connection cannot show.
// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

const POLL_INTERVAL_MS = 50;
const READ_BACK = "Tuesday at ten.";

let scratch: ScratchPg;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});

afterAll(async () => {
	await scratch?.drop();
});

/**
 * Waits until exactly one session of the scratch database waits on a lock and returns
 * the text of the query it waits in. Assumption (not executed here): pg_stat_activity
 * shows the waiting statement's text to the admin login, and lockCall's statement is
 * `select … from "calls" where … for update` as drizzle renders it.
 */
async function waitForOneLockWaiter(
	pending: Promise<unknown>,
): Promise<string> {
	// No deadline of its own (the test timeout is the hang guard): if `pending` settles first
	// it could never have waited, since the lock it would wait for is still held.
	let settled = false;
	const done = (): void => {
		settled = true;
	};
	// Both arms handled: watching it never turns its rejection into an unhandled one.
	pending.then(done, done);
	for (;;) {
		const rows = await scratch.admin(
			"select query from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'",
			[scratch.database],
		);
		if (rows.length === 1) return String(rows[0]?.query);
		if (settled) throw new Error("second confirmation never waited");
		await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
	}
}

/** lockCall's row lock on the call (not the step-5 UPDATE of the pending action); FOR NO KEY UPDATE since DR2-5. */
const CALL_LOCK =
	/\bfrom\s+"calls"\s+where\b[\s\S]*\bfor\s+(?:no\s+key\s+)?update\b/i;

test("G1: two sessions confirm one action at once: the second waits on the call lock, then is already_resolved; one run", async () => {
	const connA = scratch.connect("owner", 1);
	const connB = scratch.connect("owner", 1);
	let release: () => void = () => {};
	try {
		const depsA = pgServiceDeps(connA.db, {});
		const depsB: ServiceDeps = {
			...pgServiceDeps(connB.db, {}),
			ids: new SequentialIdGenerator(1_000_000),
		};
		const { call } = await startCall(depsA, {
			provider: "sim",
			provider_call_id: "g1",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		});
		await appendTurn(depsA, call.id, {
			role: "caller",
			kind: "speech",
			text: "book me in",
		});
		const { action_id } = await propose(depsA, {
			call_id: call.id,
			tool_name: "book_appointment",
			payload: { starts_at: "2030-01-08T15:00:00.000Z" },
			read_back: READ_BACK,
		});
		await noteReadBackSpoken(depsA, {
			call_id: call.id,
			turn_row_id: null,
			spoken_text: READ_BACK,
		});
		await appendTurn(depsA, call.id, {
			role: "caller",
			kind: "dtmf",
			text: "1",
		});
		const input = {
			call_id: call.id,
			action_id,
			source: "dtmf" as const,
			dtmf_digits: "1",
		};
		const onThrow = () => ({ status: "error", code: "internal" });

		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let entered: () => void = () => {};
		const inside = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const runs: string[] = [];
		// A confirms and then holds its transaction open inside `run`.
		const first = confirmAndRun(
			depsA,
			input,
			async () => {
				runs.push("a");
				entered();
				await held;
				return { status: "ok" };
			},
			onThrow,
		);
		await inside;
		const second = confirmAndRun(
			depsB,
			input,
			async () => {
				runs.push("b");
				return { status: "ok" };
			},
			onThrow,
		);
		// B waits on the call row lock taken by lockCall, not on the action row.
		const waiting = await waitForOneLockWaiter(second);
		expect(waiting).toMatch(CALL_LOCK);
		expect(waiting).not.toMatch(/update\s+"pending_actions"/i);
		release();

		expect(await first).toMatchObject({ ok: true });
		expect(await second).toMatchObject({
			ok: false,
			error: { code: "already_resolved" },
		});
		expect(runs).toEqual(["a"]);
		const confirmed = await connA.db.execute(
			sql`select count(*)::int as n from audit_events where action = 'action_confirmed'`,
		);
		expect(confirmed.rows[0]?.n).toBe(1);
	} finally {
		release();
		await connA.close();
		await connB.close();
	}
});
