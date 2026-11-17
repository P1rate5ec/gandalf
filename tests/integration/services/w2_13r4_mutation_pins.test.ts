// OP-28: regression pins for mutations that survived the final review of round 3 (the code is
// correct today; each pin fails under its mutation).
// - OP-28a: a card spoken in digit WORDS, its first half stored before the outage and its second
//   half after, is redacted at replay (the stored half holds no run of digit words). Catches a
//   redaction check that only knows digits.
// - OP-28c: a call whose only erasure marker is a read-back the age purge blanked (its turns not
//   yet expired, no erased contact) counts as erased: a record replayed into it adds nothing.
//   Catches dropping the blanked read-back check from isErasedCall.
// (OP-28b, the superseding rule's exact match and cap, is in
// tests/unit/adapters/spool/w2_13r4_supersede_pins.test.ts.)
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { auditEvents, pendingActions, tasks } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { appendTurn, startCall } from "../../../src/services/calls.js";
import { propose } from "../../../src/services/pending_actions.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import { EXPIRED } from "../../../src/services/retention_markers.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	FileMirror,
	ListingSpool,
	linesOf,
	spoolDir,
} from "./w2_13r_support.js";
import { rowsOf, speakIn, uuid } from "./w2_13r4_support.js";

const DIGIT_WORD_RUN =
	/\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:\s+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){3,}\b/i;

let h: Harness | undefined;
let deps: TestDeps | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	await deps?.close();
	deps = undefined;
	tmp?.remove();
	tmp = undefined;
});

describe("OP-28: pins for surviving mutations", () => {
	test("OP-28a regression pin: a card spoken in digit words across the outage is redacted at replay, in the row and in the spool file", async () => {
		const x = await openSession({
			is_simulated: false,
			steps: [{ events: say("Okay.") }],
		});
		h = x;
		const words = (digits: string) =>
			[...digits]
				.map(
					(d) =>
						[
							"zero",
							"one",
							"two",
							"three",
							"four",
							"five",
							"six",
							"seven",
							"eight",
							"nine",
						][Number(d)],
				)
				.join(" ");
		const firstEight = `4${"1".repeat(7)}`;
		await collect(x.session.greet());
		await speakIn(x.session, `my card is ${words(firstEight)}`);
		const [half] = (await rowsOf(x.db, x.session.callId)).filter((r) =>
			r.text.startsWith("my card is"),
		);
		expect(half?.text, "the half is stored as said (precondition)").toMatch(
			DIGIT_WORD_RUN,
		);
		x.outage.goDown();
		await speakIn(x.session, `${words("1".repeat(8))} thanks`);
		await x.session.end("caller_hangup");
		x.outage.goUp();
		tmp = spoolDir("w2-13r4-op28a-");
		const mirror = new FileMirror(x, tmp.dir);
		await mirror.sync();
		expect((await replaySpool(mirror.spool, x.services)).failed).toEqual([]);
		const rows = await rowsOf(x.db, x.session.callId);
		expect(rows.find((r) => r.id === half?.id)?.text).toBe(
			`my card is ${CARD_REDACTION_MARK}`,
		);
		expect(rows.filter((r) => DIGIT_WORD_RUN.test(r.text))).toEqual([]);
		expect(linesOf(tmp.file).filter((l) => DIGIT_WORD_RUN.test(l))).toEqual([]);
	});

	test("OP-28c regression pin: a call whose only erasure marker is a read-back the age purge blanked adds nothing from a replayed record", async () => {
		const d = await createTestDeps();
		deps = d;
		const { call } = await startCall(d, {
			provider: "testvoice",
			provider_call_id: "pc-r4-blanked",
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		await appendTurn(d, call.id, {
			role: "caller",
			kind: "speech",
			text: "please book the estimate",
		});
		await propose(d, {
			call_id: call.id,
			tool_name: "book_appointment",
			payload: { starts_at: "2030-01-08T15:00:00.000Z" },
			read_back: "Tuesday at ten.",
		});
		// The age purge after the transcript period: call data (the read-back) blanked; the
		// transcript is expired by its own command later, so the turns are not marked yet.
		await purgeExpiredPersonalData(
			d,
			new Date(START.getTime() + 91 * 86_400_000),
		);
		const actions = await d.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, call.id));
		expect(
			actions.map((a) => a.readBack),
			"the read-back is blanked (precondition)",
		).toEqual([EXPIRED]);
		const turnsBefore = await rowsOf(d.db, call.id);
		expect(
			turnsBefore.map((t) => t.text),
			"the turns carry no marker (precondition)",
		).toEqual(["please book the estimate"]);
		const report = await replaySpool(
			new ListingSpool([
				{
					spool_id: uuid(0x4280),
					recorded_at: START.toISOString(),
					call: {
						provider: "testvoice",
						provider_call_id: "pc-r4-blanked",
						from_e164: null,
						to_e164: null,
					},
					captured: { name: "Zorbo Testcaller" },
					turns: [{ role: "caller", text: "and the late words" }],
					reason: "database_unavailable",
					urgent: true,
				},
			]),
			d,
		);
		expect(report.failed).toEqual([]);
		expect(await rowsOf(d.db, call.id)).toEqual(turnsBefore);
		expect(await d.db.select().from(tasks)).toEqual([]);
		const skipped = (await d.db.select().from(auditEvents)).filter((a) =>
			a.action.includes("erased"),
		);
		expect(skipped, "audited as met an erased call").toHaveLength(1);
	});
});
