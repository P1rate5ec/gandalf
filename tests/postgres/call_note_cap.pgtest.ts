// F-01, Task 8 on a real PostgreSQL server: two workers at the fiftieth note. The cap is counted
// under the ledger's lock, so they cannot both see forty-nine.
import { like } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import { applyRuntimeGrants } from "../../src/db/runtime_role.js";
import { carrierDeliveries } from "../../src/db/schema.js";
import type { DeliverySettings } from "../../src/services/delivery/settings.js";
import { MORE_CALLS } from "../../src/services/delivery/source_call_note.js";
import { runPass } from "../../src/services/delivery/worker.js";
import { ended, seedRows } from "../integration/delivery/call_note_support.js";
import { FakeSender, ON, type World } from "../integration/delivery/support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const CONFIG = { locale: { timezone: "America/Toronto" } };
const SETTINGS: DeliverySettings = {
	...ON,
	call_notes: true,
	owner_alerts: false,
	outbound_messages: false,
	follow_ups: false,
	text_replies: false,
};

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

// Catches: a count read before the lock, and a line each worker makes for itself.
test("forty-nine sent, two calls, two workers at once: one note and one line", async () => {
	const deps = (as: "owner" | "runtime") => ({
		...pgServiceDeps(scratch.connect(as, 2).db, CONFIG),
		ids: new RandomIdGenerator(),
	});
	const owner = deps("owner");
	const world = {
		deps: owner,
		now: () => owner.clock.now(),
	} as unknown as World;
	await seedRows(world, 49, owner.clock.now());
	await ended(world);
	await ended(world);
	const sender = new FakeSender();
	const workers = [deps("runtime"), deps("runtime")];
	const both = () =>
		Promise.all(workers.map((w) => runPass(w, SETTINGS, { sender })));
	for (const report of await both()) expect(report.errors).toBe(0);
	const notes = () => sender.sent.filter((m) => m.body !== MORE_CALLS);
	expect(notes()).toHaveLength(1);
	await both();
	await both();
	expect(notes()).toHaveLength(1);
	expect(sender.sent.filter((m) => m.body === MORE_CALLS)).toHaveLength(1);
	const lines = await owner.db
		.select()
		.from(carrierDeliveries)
		.where(like(carrierDeliveries.idempotencyKey, "call_note_more:%"));
	expect(lines).toHaveLength(1);
	const blocked = (await owner.db.select().from(carrierDeliveries)).filter(
		(r) => r.errorCode === "call_note_cap",
	);
	expect(blocked).toHaveLength(1);
});
