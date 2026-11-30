// CTO night review m-1, ruling D-121, on a real PostgreSQL server: the reminder's note has one
// deadline of 500 ms in all, not 500 ms for each read. Five tables of the note's are each held
// under an ACCESS EXCLUSIVE lock by a session of their own; each lock is let go 350 ms after the
// worker starts to wait on it, so every read alone stays inside a 500 ms statement_timeout while
// together they would hold the emergency about 1.75 s. With one deadline the note gives up near
// 500 ms, the emergency goes with its plain body, and one `call_note_unbuilt` line is logged.
import { sql } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import { applyRuntimeGrants } from "../../src/db/runtime_role.js";
import { noteText } from "../../src/domain/call_note/note.js";
import { buildCallNote } from "../../src/services/call_note.js";
import type { DeliverySettings } from "../../src/services/delivery/settings.js";
import {
	alertKey,
	loadAlert,
} from "../../src/services/delivery/source_alert.js";
import { endedAlert } from "../integration/delivery/call_note_support.js";
import { ON, type World } from "../integration/delivery/support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const CONFIG = { locale: { timezone: "America/Toronto" } };
/** Read by the note and not by loadAlert's own read (owner_alerts, calls). */
const TABLES = [
	"pending_actions",
	"audit_events",
	"appointments",
	"leads",
	"outbound_messages",
];
/** Each lock, from the moment the worker waits on it. Below 500 ms with room for the polling. */
const HOLD_MS = 350;
const DEADLINE_MS = 500;
/** The deadline, one lock wait's worth for polling and a loaded machine; the old code takes >= 5 x 350. */
const WALL_MS = DEADLINE_MS + HOLD_MS + 150;
const SETTINGS: DeliverySettings = {
	...ON,
	outbound_messages: false,
	follow_ups: false,
	text_replies: false,
};
const TODAY = (id: string, n: number) =>
	`Emergency call (reminder ${n}): a caller reported something urgent and nobody has acknowledged it yet. Open the urgent task now. Alert ${id.slice(0, 8)}.`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let scratch: ScratchPg;
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	const c = await scratch.client("owner");
	try {
		const done = await applyRuntimeGrants(
			c,
			{ runtime_role: scratch.runtime_role, owner_role: scratch.owner_role },
			"public",
		);
		if (!done.ok) throw new Error("the grants were refused");
	} finally {
		await c.end();
	}
});
afterAll(async () => {
	await scratch?.drop();
});

test("m-1 (D-121): five locked reads, each short: the note gives up near 500 ms in all, the emergency goes plain", async () => {
	const owner = {
		...pgServiceDeps(scratch.connect("owner", 2).db, CONFIG),
		ids: new RandomIdGenerator(),
	};
	const worker = {
		...pgServiceDeps(scratch.connect("runtime", 1).db, CONFIG),
		ids: new RandomIdGenerator(),
	};
	// As the production pool starts its sessions (src/db/bounded_pool.ts): a 1 s lock timeout and a
	// 3 s statement timeout, both longer than any one wait here.
	await worker.db.execute(sql`set lock_timeout = '1s'`);
	await worker.db.execute(sql`set statement_timeout = '3s'`);
	const now = () => owner.clock.now();
	const { id, callId } = await endedAlert({
		deps: owner,
		now,
	} as unknown as World);
	const candidate = {
		source: "owner_alert" as const,
		source_id: id,
		key: alertKey(id, 1, 2),
		recipient_kind: "owner" as const,
	};
	const logs: [string, Record<string, unknown>][] = [];
	let pid = 0;
	const load = () =>
		worker.db.transaction(async (tx) => {
			pid = Number(
				(await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`))
					.rows[0]?.pid,
			);
			const loaded = await loadAlert(
				{ ...worker, db: tx },
				SETTINGS,
				candidate,
				(event, fields) => logs.push([event, fields]),
			);
			// The emergency's own transaction goes on, with its own timeout back.
			const timeout = (
				await tx.execute<{ t: string }>(
					sql`select current_setting('statement_timeout') as t`,
				)
			).rows[0]?.t;
			return { loaded, timeout };
		});

	// The control, nothing locked: this reminder carries the note.
	const note = await buildCallNote(owner, callId);
	expect(note).toBeDefined();
	const control = await load();
	expect(control.loaded?.body).toBe(
		`${TODAY(id, 2)} ${noteText(note as NonNullable<typeof note>)}`,
	);
	expect(logs).toEqual([]);
	// D-124 (C-5): after a note that was built, the emergency's own timeout is back too.
	expect(control.timeout).toBe("3s");

	const holders = new Map<string, pg.Client>();
	const watcher = await scratch.client("owner");
	const waited: string[] = [];
	let watching = true;
	try {
		for (const table of TABLES) {
			const c = await scratch.client("owner");
			holders.set(table, c);
			await c.query("begin");
			await c.query(`lock table ${table} in access exclusive mode`);
		}
		const watch = (async () => {
			while (watching) {
				const { rows } = await watcher.query<{ relname: string }>(
					"select c.relname from pg_locks l join pg_class c on c.oid = l.relation where l.pid = $1 and not l.granted",
					[pid],
				);
				for (const { relname } of rows)
					if (holders.has(relname) && !waited.includes(relname)) {
						waited.push(relname);
						const holder = holders.get(relname);
						setTimeout(
							() => void holder?.query("rollback").catch(() => {}),
							HOLD_MS,
						);
					}
				await sleep(10);
			}
		})();
		const t0 = performance.now();
		const run = load();
		const result = await run.finally(() => {
			watching = false;
		});
		const took = performance.now() - t0;
		await watch;

		// The note stopped near its one deadline: at most one lock waited out, and a second cut short.
		expect(Math.round(took)).toBeLessThan(WALL_MS);
		expect(waited.length).toBeLessThanOrEqual(2);
		// The emergency goes, plain, and its transaction's own timeout is back.
		expect(result.loaded?.body).toBe(TODAY(id, 2));
		expect(result.timeout).toBe("3s");
		expect(logs).toEqual([["call_note_unbuilt", { source: "owner_alert" }]]);
	} finally {
		watching = false;
		for (const c of holders.values()) {
			await c.query("rollback").catch(() => {});
			await c.end().catch(() => {});
		}
		await watcher.end().catch(() => {});
	}
}, 30_000);
