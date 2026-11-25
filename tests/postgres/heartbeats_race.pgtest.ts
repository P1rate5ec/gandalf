// F-02, Task 3, Review Focus 4 on a real server: an "off" worker and a sending one at the same
// moment, on two connections. Catches a write that reads the row first and then writes it: the
// reader sees the old word, waits for the other's transaction, and puts "off" over "on".
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { processHeartbeats } from "../../src/db/schema_heartbeats.js";
import { WARN_AFTER_MS } from "../../src/domain/heartbeat/words.js";
import { readBeats, recordWorker } from "../../src/services/heartbeats.js";
import { START } from "../integration/services/support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
let scratch: ScratchPg;
beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});
afterAll(async () => {
	await scratch?.drop();
});
const CONFIG = { locale: { timezone: "America/Toronto" } };
const deps = () => pgServiceDeps(scratch.connect("owner", 1).db, CONFIG);

beforeEach(async () => {
	await deps().db.delete(processHeartbeats);
});

/** A session of this database that waits for another's lock: a condition, not an amount of time. */
async function someoneWaits(): Promise<void> {
	for (;;) {
		const rows = await scratch.admin(
			"select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
		);
		if (rows.length > 0) return;
		await new Promise((done) => setTimeout(done, 20));
	}
}

test.each([
	["the row says off", true],
	["there is no row yet", false],
])(
	"off never goes over an on that is being written: %s",
	async (_name, seeded) => {
		const reader = deps();
		if (seeded) await recordWorker(reader, "off");
		const sender = await scratch.client("owner");
		try {
			await sender.query("begin");
			await sender.query(
				"insert into process_heartbeats (name, state, updated_at) values ('delivery_worker', 'on', $1) on conflict (name) do update set state = excluded.state, updated_at = excluded.updated_at",
				[START],
			);
			const off = recordWorker(deps(), "off");
			await someoneWaits();
			await sender.query("commit");
			await off;
		} finally {
			await sender.end();
		}
		expect((await readBeats(reader)).worker).toMatchObject({
			state: "on",
			updated_at: START,
		});
	},
);

/* Fix round 1, F1: the row is an `on` that has been silent for more than ten minutes, and the sender
   is in the middle of its next word. It commits, or it dies there. Catches: an age rule that
   ends when the sender's transaction does (the second), and one read before it (the first). */
test.each(["commit", "rollback"])(
	"off never goes over an old on while the sender's next word is written: %s",
	async (end) => {
		const reader = deps();
		const old = new Date(START.getTime() - WARN_AFTER_MS - 60_000);
		await recordWorker({ ...reader, clock: new ManualClock(old) }, "on");
		const sender = await scratch.client("owner");
		try {
			await sender.query("begin");
			await sender.query(
				"update process_heartbeats set updated_at = $1 where name = 'delivery_worker'",
				[START],
			);
			const off = recordWorker(deps(), "off");
			await someoneWaits();
			await sender.query(end);
			await off;
		} finally {
			await sender.end();
		}
		expect((await readBeats(reader)).worker).toMatchObject({
			state: "on",
			updated_at: end === "commit" ? START : old,
		});
	},
);

test("many at once, on and off: on is what stands", async () => {
	const workers = Array.from({ length: 8 }, () => deps());
	await Promise.all(
		workers.map((d, i) => recordWorker(d, i % 2 === 0 ? "off" : "on")),
	);
	expect((await readBeats(deps())).worker).toMatchObject({ state: "on" });
});
