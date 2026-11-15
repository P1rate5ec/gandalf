import { describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SystemClock } from "../../../src/adapters/clock/system.js";
import { RandomIdGenerator } from "../../../src/adapters/ids/random.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { DisabledMessageSender } from "../../../src/adapters/messaging/disabled.js";
import { expectErr } from "../../support/narrow.js";

const UUID_V4 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("clock", () => {
	test("SystemClock returns the current time", () => {
		const before = Date.now();
		const now = new SystemClock().now().getTime();
		expect(now).toBeGreaterThanOrEqual(before);
		expect(now).toBeLessThanOrEqual(Date.now());
	});

	test("ManualClock set and advance; returned dates are copies", () => {
		const clock = new ManualClock(new Date("2026-03-08T09:59:00Z"));
		clock.advance(60_000);
		expect(clock.now().toISOString()).toBe("2026-03-08T10:00:00.000Z");
		clock.now().setFullYear(1999);
		expect(clock.now().toISOString()).toBe("2026-03-08T10:00:00.000Z");
		clock.set(new Date("2027-01-01T00:00:00Z"));
		expect(clock.now().toISOString()).toBe("2027-01-01T00:00:00.000Z");
	});
});

describe("ids", () => {
	test("random ids are valid v4 UUIDs and differ", () => {
		const ids = new RandomIdGenerator();
		const a = ids.uuid();
		expect(a).toMatch(UUID_V4);
		expect(ids.uuid()).not.toBe(a);
	});

	test("sequential ids are deterministic valid UUIDs", () => {
		const ids = new SequentialIdGenerator();
		expect(ids.uuid()).toBe("00000000-0000-4000-8000-000000000001");
		expect(ids.uuid()).toBe("00000000-0000-4000-8000-000000000002");
		const other = new SequentialIdGenerator(254);
		expect(other.uuid()).toBe("00000000-0000-4000-8000-0000000000ff");
		expect(other.uuid()).toMatch(UUID_V4);
	});
});

describe("messaging", () => {
	test("DisabledMessageSender always reports not_configured", async () => {
		const result = await new DisabledMessageSender().send({
			channel: "sms",
			to: "+15550100",
			body: "hi",
			idempotency_key: "k1",
		});
		expect(expectErr(result).error.code).toBe("not_configured");
	});
});
