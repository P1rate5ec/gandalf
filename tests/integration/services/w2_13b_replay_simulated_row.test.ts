// Task 13b, replay onto a row a simulated call created. Fix round 2, Part Q (overrides the round-1
// narrowing): the spool record carries an optional boolean `simulated`, written `true` only by a
// simulated session; replay allows an existing simulated row only for a record so marked. This
// control goes through a real simulated session's record: it carries the flag, and replay
// imports it onto its own simulated row as today (the row stays simulated).
// Old -> new: round 1 seeded the row with startCall and replayed a hand-built record without the
// flag; that record is now a REAL call's record and is refused on a simulated row
// (w2_13b_simulated_record.test.ts).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { calls, tasks } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { expectPresent } from "../../support/narrow.js";
import {
	collect,
	type Harness,
	openSession,
	said,
} from "../../unit/receptionist/support.js";

let h: Harness | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
});

describe("a simulated session's record replays onto its own simulated row (Task 13b Part Q)", () => {
	test("control: the record carries simulated true and imports onto the simulated row as today", async () => {
		h = await openSession();
		await collect(h.session.greet());
		const [row] = await h.db
			.select()
			.from(calls)
			.where(eq(calls.id, h.session.callId));
		expect(row?.isSimulated).toBe(true);
		h.outage.goDown();
		expect(
			said(
				await collect(h.session.handleInput({ kind: "speech", text: "hello" })),
			).at(-1),
		).toBe(LINES.fallback_ask_name);
		await h.session.end("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
		expect(
			(h.spool.records[0] as { simulated?: unknown } | undefined)?.simulated,
		).toBe(true);
		h.outage.goUp();
		const report = await replaySpool(h.spool, h.services);
		expect(report.failed).toEqual([]);
		expect(report.imported).toBe(1);
		const rows = await h.db
			.select()
			.from(calls)
			.where(eq(calls.providerCallId, "call-1"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(row?.id);
		expect(rows[0]?.isSimulated).toBe(true);
		expect(expectPresent(rows[0]).endedAt).not.toBeNull();
		const callbacks = (await h.db.select().from(tasks)).filter(
			(t) => t.callId === row?.id && t.kind === "callback",
		);
		expect(callbacks).toHaveLength(1);
	});
});
