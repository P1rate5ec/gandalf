// F-01, Task 9 on a real PostgreSQL server: a slow or locked read of the note does not hold an
// emergency back. Another session holds a table of the note's under an ACCESS EXCLUSIVE lock; the
// worker's own connection has a short lock timeout, as the production pool has one
// (src/db/bounded_pool.ts). The failed read is the note's alone: the emergency's transaction goes on.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import { applyRuntimeGrants } from "../../src/db/runtime_role.js";
import { carrierDeliveries } from "../../src/db/schema.js";
import type { DeliverySettings } from "../../src/services/delivery/settings.js";
import { runPass } from "../../src/services/delivery/worker.js";
import { endedAlert } from "../integration/delivery/call_note_support.js";
import {
	FakeSender,
	ON,
	OWNER,
	type World,
} from "../integration/delivery/support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const CONFIG = { locale: { timezone: "America/Toronto" } };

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

test("a locked table of the note's: today's words, in the same pass, and its row is written", async () => {
	const owner = {
		...pgServiceDeps(scratch.connect("owner", 2).db, CONFIG),
		ids: new RandomIdGenerator(),
	};
	const worker = {
		...pgServiceDeps(scratch.connect("runtime", 1).db, CONFIG),
		ids: new RandomIdGenerator(),
	};
	await worker.db.execute(sql`set lock_timeout = '50ms'`);
	const now = () => owner.clock.now();
	const { id } = await endedAlert({ deps: owner, now } as unknown as World);
	const sender = new FakeSender();
	const settings: DeliverySettings = {
		...ON,
		outbound_messages: false,
		follow_ups: false,
		text_replies: false,
	};
	const pass = (ms: number) => {
		const clock = { now: () => new Date(now().getTime() + ms) };
		return runPass({ ...worker, clock }, settings, { sender });
	};
	const holder = await scratch.client("owner");
	try {
		await holder.query("begin");
		await holder.query("lock table appointments in access exclusive mode");
		// The control: the first text reads none of it, and goes while the lock is held.
		expect(await pass(0)).toMatchObject({ sent: 1, errors: 0 });
		expect(await pass(settings.alert.chase_ms)).toMatchObject({
			sent: 1,
			errors: 0,
		});
		expect(sender.sent.at(-1)).toMatchObject({
			to: OWNER,
			body: expect.stringMatching(
				/^Emergency call \(reminder 2\): .* Alert [0-9a-f]{8}\.$/,
			),
		});
		expect(
			await owner.db
				.select({ state: carrierDeliveries.state })
				.from(carrierDeliveries)
				.where(eq(carrierDeliveries.sourceId, id)),
		).toEqual([{ state: "sent" }, { state: "sent" }]);
	} finally {
		await holder.query("rollback");
		await holder.end();
	}
	// The lock let go, the note is there: the lock was all that was wrong.
	const free = { ...settings, alert: { ...settings.alert, max_per_person: 3 } };
	await runPass(
		{
			...worker,
			clock: { now: () => new Date(now().getTime() + 2 * ON.alert.chase_ms) },
		},
		free,
		{ sender },
	);
	const last = sender.sent.filter((m) => m.to === OWNER).at(-1)?.body;
	expect(last).toMatch(/reminder 3/);
	expect(last).toContain("Maria Lopez (confirmed on this call).");
});
