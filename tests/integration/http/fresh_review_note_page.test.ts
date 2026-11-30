// RD2-Q7, finding 9 of the fresh review of RD-2: the call page's "Called from" takes the note's
// screening only when a note was built. When it could not be built, a caller ID that rule G hides
// beside the confirmed number (RD-N23) is shown. Fictional 555-01xx numbers.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { calls, callTurns, pendingActions } from "../../../src/db/schema.js";
import { type AdminFixture, createAdminFixture, GOOD_AUTH } from "./support.js";

let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture({
		locale: { timezone: "America/Toronto", currency: "CAD" },
	});
});
afterAll(() => fx?.close());

/** A call from +14165550199 on which +14165550123 was agreed to: together, a Luhn window. */
async function pairCall(): Promise<string> {
	const at = fx.deps.clock.now();
	const [row] = await fx.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "twilio",
			providerCallId: `fresh-${at.getTime()}-${Math.round(performance.now())}`,
			fromE164: "+14165550199",
			startedAt: new Date(at.getTime() - 120_000),
			endedAt: at,
			endReason: "caller_hangup",
		})
		.returning();
	const id = row?.id ?? "";
	await fx.deps.db.insert(callTurns).values({
		callId: id,
		seq: 1,
		role: "caller",
		kind: "speech",
		text: "Hello",
	});
	await fx.deps.db.insert(pendingActions).values({
		callId: id,
		toolName: "save_caller_details",
		payload: { phone_e164: "+14165550123" },
		payloadHash: "h",
		readBack: "I have your number.",
		status: "confirmed",
		issuedAfterCallerSeq: 1,
		expiresAt: at,
		createdAt: at,
		resolvedAt: at,
		result: { status: "ok", code: null },
	});
	return id;
}

async function page(id: string): Promise<string> {
	const got = await fx.app.inject({
		method: "GET",
		url: `/calls/${id}`,
		headers: { authorization: GOOD_AUTH },
	});
	expect(got.statusCode).toBe(200);
	return got.body;
}
const CALLER_ID = /416[ -]?555[ -]?0199/;

test("guard: with the note built, the caller ID beside the confirmed number is not on the page", async () => {
	const body = await page(await pairCall());
	expect(body).toContain("416 555 0123");
	expect(body).not.toMatch(CALLER_ID);
});

test("RD2-R9: with a note that cannot be built, the caller ID is still not shown", async () => {
	const id = await pairCall();
	const rename = (from: string, to: string) =>
		fx.deps.db.execute(sql.raw(`alter table ${from} rename to ${to}`));
	/* Only the note's part reads this table (call_note_page.test.ts does the same). */
	await rename("appointments", "appointments_gone");
	try {
		const body = await page(id);
		expect(body).toContain("This note could not be built.");
		expect(body).not.toMatch(CALLER_ID);
	} finally {
		await rename("appointments_gone", "appointments");
	}
});
