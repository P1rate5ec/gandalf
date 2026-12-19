// Lane settler (D-184 note; FL-381, FL-382): this month's usage against the configured caps, for
// the phone's More > Usage and the low-headroom warning on Today.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { calls, contacts, outboundMessages } from "../../../src/db/schema.js";
import { ownerAgentTasks } from "../../../src/db/schema_owner_agent.js";
import {
	ownerUsage,
	USAGE_WARN_PCT,
} from "../../../src/services/owner/usage.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";

// 2030-01-20 15:00 UTC is 10:00 in Toronto; the month began 2030-01-01 05:00 UTC.
const NOW = new Date("2030-01-20T15:00:00.000Z");
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		limits: {
			max_calls_per_day: 10,
			max_calls_per_number_per_day: 5,
			max_withheld_calls_per_day: 4,
			max_web_chats_per_day: 20,
		},
	});
	deps.clock.set(NOW);
});
afterEach(async () => {
	await deps.close();
});

async function call(
	at: Date,
	over: Partial<typeof calls.$inferInsert> = {},
): Promise<void> {
	await deps.db.insert(calls).values({
		direction: "inbound",
		provider: "twilio",
		providerCallId: randomUUID(),
		fromE164: "+14165550100",
		startedAt: at,
		endedAt: at,
		endReason: "caller_hangup",
		...over,
	});
}

describe("ownerUsage: counted from the records, never guessed", () => {
	test("this month's calls, messages and assistant tokens; earlier months, simulated and seeded calls left out", async () => {
		await call(ago(1));
		await call(ago(30), { fromE164: null });
		await call(new Date("2030-01-01T06:00:00.000Z"));
		// Before the month began in Toronto (still 2029-12-31 there).
		await call(new Date("2030-01-01T04:00:00.000Z"));
		await call(ago(2), { isSimulated: true });
		await call(ago(2), { isSeeded: true });
		await call(ago(2), { provider: "text_web_chat", fromE164: null });
		await call(ago(2), { provider: "web_form", fromE164: null });

		const [c] = await deps.db
			.insert(contacts)
			.values({ fullName: "Pat Example" })
			.returning({ id: contacts.id });
		const message = (status: "sent" | "failed", sentAt: Date | null) => ({
			contactId: c?.id ?? null,
			channel: "sms",
			toAddress: "+14165550100",
			template: "t",
			body: "Hi",
			status,
			idempotencyKey: randomUUID(),
			sentAt,
		});
		await deps.db
			.insert(outboundMessages)
			.values([
				message("sent", ago(3)),
				message("sent", ago(100)),
				message("sent", new Date("2029-12-30T12:00:00.000Z")),
				message("failed", null),
			]);

		const task = (
			createdAt: Date,
			inputTokens: number,
			outputTokens: number,
		) => ({
			id: randomUUID(),
			conversationId: randomUUID(),
			source: "terminal",
			request: "what's on today",
			runnerId: "r",
			heartbeatAt: createdAt,
			turnCount: 2,
			inputTokens,
			outputTokens,
			createdAt,
		});
		await deps.db
			.insert(ownerAgentTasks)
			.values([
				task(ago(5), 1000, 200),
				task(ago(50), 3000, 400),
				task(new Date("2029-12-15T12:00:00.000Z"), 99_999, 9_999),
			]);

		const got = await ownerUsage(deps);
		if (!got.ok) throw new Error(got.problem);
		const u = got.usage;
		expect(u.month).toEqual({
			key: "2030-01",
			starts_at: new Date("2030-01-01T05:00:00.000Z"),
			ends_at: new Date("2030-02-01T05:00:00.000Z"),
		});
		expect(u.timezone).toBe("America/Toronto");
		expect(u.calls).toEqual({ handled: 3, simulated: 1, web_chats: 1 });
		expect(u.messages_sent).toBe(2);
		expect(u.model.assistant).toEqual({
			turns: 4,
			input_tokens: 4000,
			output_tokens: 600,
		});
		// Nothing records the receptionist's tokens or any price: unknown, not zero (FL-381).
		expect(u.model.receptionist_tokens).toBeNull();
		expect(u.model.spend).toBeNull();
		expect(u.as_of).toEqual(NOW);
	});

	test("the caps: the rolling 24 hours the call caps count, against their configured limits", async () => {
		for (let i = 0; i < 3; i++) await call(ago(i + 1));
		await call(ago(2), { fromE164: "+14165550199" });
		await call(ago(30)); // outside the 24 hours
		await call(ago(1), { fromE164: null });
		await call(ago(1), { isSimulated: true });
		const got = await ownerUsage(deps);
		if (!got.ok) throw new Error(got.problem);
		expect(got.usage.caps).toEqual([
			{
				key: "max_calls_per_day",
				label: "Calls with a caller ID",
				used: 4,
				limit: 10,
				pct: 40,
				warn: false,
			},
			{
				key: "max_calls_per_number_per_day",
				label: "Calls from the busiest number",
				used: 3,
				limit: 5,
				pct: 60,
				warn: false,
			},
			{
				key: "max_withheld_calls_per_day",
				label: "Calls with no caller ID",
				used: 1,
				limit: 4,
				pct: 25,
				warn: false,
			},
			{
				key: "max_web_chats_per_day",
				label: "Website chats",
				used: 0,
				limit: 20,
				pct: 0,
				warn: false,
			},
		]);
		expect(got.usage.warning).toBeNull();
		expect(got.usage.warn_at_pct).toBe(USAGE_WARN_PCT);
	});

	test(`low headroom: at ${USAGE_WARN_PCT}% of a cap a warning names it; under it, none`, async () => {
		for (let i = 0; i < 3; i++) await call(ago(1), { fromE164: null });
		let got = await ownerUsage(deps);
		if (!got.ok) throw new Error(got.problem);
		expect(got.usage.warning).toBeNull(); // 3 of 4 is 75%
		await call(ago(1), { fromE164: null }); // 4 of 4
		for (let i = 0; i < 4; i++)
			await call(ago(1), { fromE164: `+1416555020${i}` }); // 4 of 10
		await call(ago(1), { fromE164: "+14165550300" }); // 5 of 10
		for (let i = 0; i < 3; i++)
			await call(ago(1), { fromE164: "+14165550301" }); // 8 of 10
		got = await ownerUsage(deps);
		if (!got.ok) throw new Error(got.problem);
		const warned = got.usage.caps.filter((c) => c.warn).map((c) => c.key);
		expect(warned).toEqual(["max_calls_per_day", "max_withheld_calls_per_day"]);
		expect(got.usage.warning).toBe(
			"Calls with no caller ID: 4 of 4 in the last 24 hours (100%). Calls with a caller ID: 8 of 10 in the last 24 hours (80%). A call over a limit is answered by fixed lines that take a message for a callback, without the assistant.",
		);
	});

	test("a business time zone that is not one is refused, never guessed", async () => {
		const bad = {
			...deps,
			config: {
				...deps.config,
				locale: { ...deps.config.locale, timezone: "Mars/Olympus" },
			},
		};
		expect(await ownerUsage(bad)).toEqual({
			ok: false,
			problem: "bad_timezone",
		});
	});
});
