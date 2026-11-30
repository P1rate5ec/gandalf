// F-01, Task 10 on a real PostgreSQL server: the note needs no new privilege. The public role sends
// one and a reminder that carries one; the office role reads one; the database refuses a note to a
// customer whoever asks.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import {
	applyRuntimeGrants,
	type RuntimeKind,
} from "../../src/db/runtime_role.js";
import { carrierDeliveries } from "../../src/db/schema.js";
import type { DeliverySettings } from "../../src/services/delivery/settings.js";
import { runPass } from "../../src/services/delivery/worker.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { getCallView } from "../../src/services/inspection.js";
import {
	ended,
	endedAlert,
	NOTE,
} from "../integration/delivery/call_note_support.js";
import {
	FakeSender,
	ON,
	OWNER,
	type World,
} from "../integration/delivery/support.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const CONFIG = { locale: { timezone: "America/Toronto" } };

interface Side {
	scratch: ScratchPg;
	owner: ServiceDeps;
	role: ServiceDeps;
	world: World;
}
async function side(kind: RuntimeKind): Promise<Side> {
	const scratch = await createScratchPg(ADMIN);
	try {
		const c = await scratch.client("owner");
		try {
			expect(
				await applyRuntimeGrants(
					c,
					{
						runtime_role: scratch.runtime_role,
						owner_role: scratch.owner_role,
					},
					kind,
				),
			).toEqual({ ok: true, statements: 8 });
		} finally {
			await c.end();
		}
		const deps = (as: "owner" | "runtime"): ServiceDeps => ({
			...pgServiceDeps(scratch.connect(as, 2).db, CONFIG),
			ids: new RandomIdGenerator(),
		});
		const owner = deps("owner");
		const world = {
			deps: owner,
			now: () => owner.clock.now(),
		} as unknown as World;
		return { scratch, owner, role: deps("runtime"), world };
	} catch (error) {
		await scratch.drop();
		throw error;
	}
}
const later = (deps: ServiceDeps, ms: number): ServiceDeps => ({
	...deps,
	clock: { now: () => new Date(deps.clock.now().getTime() + ms) },
});

describe("as the public role", () => {
	let s: Side;
	beforeAll(async () => {
		s = await side("public");
	});
	afterAll(async () => {
		await s?.scratch.drop();
	});

	test("a whole pass with the fifth switch on sends one note, once", async () => {
		const id = await ended(s.world);
		const sender = new FakeSender();
		const settings: DeliverySettings = { ...ON, call_notes: true };
		for (let i = 0; i < 2; i++)
			expect(await runPass(s.role, settings, { sender })).toMatchObject({
				errors: 0,
				sent: i === 0 ? 1 : 0,
			});
		expect(sender.sent).toMatchObject([
			{ channel: "sms", to: OWNER, body: NOTE },
		]);
		expect(
			await s.owner.db
				.select({ key: carrierDeliveries.idempotencyKey })
				.from(carrierDeliveries)
				.where(eq(carrierDeliveries.sourceId, id)),
		).toEqual([{ key: `call_note:${id}` }]);
	});

	test("an emergency reminder carries one", async () => {
		await endedAlert(s.world);
		const sender = new FakeSender();
		const settings: DeliverySettings = {
			...ON,
			call_notes: false,
			outbound_messages: false,
			follow_ups: false,
		};
		await runPass(s.role, settings, { sender });
		await runPass(later(s.role, ON.alert.chase_ms), settings, { sender });
		expect(sender.sent).toHaveLength(2);
		expect(sender.sent[0]?.body).not.toContain("Maria");
		expect(sender.sent[1]?.body).toContain(
			"Maria Lopez (confirmed on this call).",
		);
	});

	test("a call note to a customer is refused by the database, as either role", async () => {
		for (const deps of [s.role, s.owner])
			for (const over of [
				{ recipientKind: "customer" as const },
				{ channel: "whatsapp" as const },
			])
				expect(
					await deps.db
						.insert(carrierDeliveries)
						.values({
							id: randomUUID(),
							source: "call_note",
							sourceId: randomUUID(),
							idempotencyKey: `k-${randomUUID()}`,
							recipientKind: "owner",
							channel: "sms",
							toAddress: OWNER,
							state: "sent",
							attempts: 1,
							createdAt: deps.clock.now(),
							updatedAt: deps.clock.now(),
							...over,
						})
						.then(
							() => "stored",
							(e: unknown) =>
								`${errorCode(e)} ${(e as { cause?: { constraint?: string } }).cause?.constraint}`,
						),
				).toBe("23514 carrier_deliveries_call_note_check");
	});
});

describe("as the office role", () => {
	let s: Side;
	beforeAll(async () => {
		s = await side("office");
	});
	afterAll(async () => {
		await s?.scratch.drop();
	});

	test("the call's page has its note", async () => {
		const id = await ended(s.world);
		expect(await getCallView(s.role, id)).toMatchObject({
			ok: true,
			value: {
				note: {
					state: "note",
					lines: expect.arrayContaining([
						"Maria Lopez (confirmed on this call).",
					]),
				},
			},
		});
	});
});
