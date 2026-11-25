import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { carrierDeliveries } from "../../../src/db/schema.js";
import { DELIVERY_STATES } from "../../../src/db/schema_carrier.js";
import {
	deliveriesOf,
	followUpKey,
	outboundKey,
} from "../../../src/services/delivery/shown.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

/* FL-119: the delivery record of each message a page shows, by the record's own key. */

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	vi.restoreAllMocks();
	await deps.close();
});

const at = new Date("2030-01-07T14:00:00Z");
const later = new Date("2030-01-07T14:30:00Z");
function row(
	key: string,
	over: Partial<typeof carrierDeliveries.$inferInsert> = {},
): typeof carrierDeliveries.$inferInsert {
	return {
		id: randomUUID(),
		source: "outbound_message",
		sourceId: key,
		idempotencyKey: key,
		recipientKind: "customer",
		channel: "sms",
		toAddress: "+14165550147",
		state: "sent",
		attempts: 1,
		createdAt: at,
		updatedAt: later,
		...(over.state === "retry" ? { notBefore: later } : {}),
		...(over.state === "sending"
			? { leaseOwner: "a worker", leasedUntil: later }
			: {}),
		...over,
	};
}

test("the keys are the worker's own", () => {
	expect(outboundKey("abc")).toBe("outbound:abc");
	expect(followUpKey("abc")).toBe("follow_up:abc");
});

test("every state, with the time it was last written; a key with no record is not in it", async () => {
	const ids = DELIVERY_STATES.map((state) => ({ state, id: randomUUID() }));
	await deps.db
		.insert(carrierDeliveries)
		.values(ids.map(({ state, id }) => row(outboundKey(id), { state })));
	const none = outboundKey(randomUUID());
	const found = await deliveriesOf(deps, [
		...ids.map(({ id }) => outboundKey(id)),
		none,
	]);
	expect(found.size).toBe(DELIVERY_STATES.length);
	expect(found.has(none)).toBe(false);
	for (const { state, id } of ids)
		expect(found.get(outboundKey(id))).toEqual({ state, at: later });
});

// Catches: the record looked for by its source id alone.
test("another kind of message with the same id says nothing of this one", async () => {
	const id = randomUUID();
	await deps.db
		.insert(carrierDeliveries)
		.values(row(followUpKey(id), { source: "follow_up", sourceId: id }));
	expect((await deliveriesOf(deps, [outboundKey(id)])).size).toBe(0);
	expect(
		(await deliveriesOf(deps, [followUpKey(id)])).get(followUpKey(id))?.state,
	).toBe("sent");
});

test("two hundred rows are read with one query, and no key reads nothing", async () => {
	const ids = Array.from({ length: 200 }, () => randomUUID());
	await deps.db
		.insert(carrierDeliveries)
		.values(ids.map((id) => row(outboundKey(id))));
	const reads = [
		vi.spyOn(deps.db, "select"),
		vi.spyOn(deps.db, "selectDistinct"),
		vi.spyOn(deps.db, "execute"),
		vi.spyOn(deps.db, "transaction"),
	];
	const count = () => reads.reduce((n, spy) => n + spy.mock.calls.length, 0);
	expect((await deliveriesOf(deps, [])).size).toBe(0);
	expect(count()).toBe(0);
	const found = await deliveriesOf(deps, ids.map(outboundKey));
	expect(found.size).toBe(200);
	expect(count()).toBe(1);
});

// A page that cannot read it must be able to say so: an empty answer would read as "Prepared".
test("a table that cannot be read is an error, not an empty answer", async () => {
	await deps.db.execute("alter table carrier_deliveries rename to gone");
	await expect(
		deliveriesOf(deps, [outboundKey(randomUUID())]),
	).rejects.toThrow();
});
