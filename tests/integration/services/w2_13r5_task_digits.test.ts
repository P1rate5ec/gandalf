// OP-31 (review GR-2): no task body ever carries captured digits. A captured phone that will not
// parse is not copied into the callback task: the task says a number was given that could not be
// read and points to the call's transcript. The lead is not lost: the callback task still exists
// for the call, open, titled as a callback, and the call keeps the line's caller ID.
// - OP-31a: the reviewer's sequence through a real session spooled from its start: the
//   fallback's bounded close takes 12 card digits as the phone, then the last group; the records
//   are replayed in three orders (in the middle of the call and after it; all attempts in one go
//   after the call; the latest attempt first). With a default country the 12 digits do not parse
//   and today the first import copies them into the task body ("Unparsed phone: ..."), where no
//   later attempt removes them. Without one they go to the contact's raw phone and are withdrawn
//   (a regression pin), and the latest attempt first never imports them (its capture no longer
//   holds the phone; a regression pin).
// - OP-31b: at the import: a record whose captured phone does not parse (12 card digits, or a short
//   ordinary run) gives a callback task without those digits that says a number could not be read
//   and points to the transcript.
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	CALLER,
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	CARD_LAST_GROUP,
	CARD_TWELVE,
	callByProviderId,
	FileMirror,
	ListingSpool,
	spoolDir,
} from "./w2_13r_support.js";
import { cardDigitsInDatabase } from "./w2_13r2_support.js";
import { CANADA, speakIn, uuid } from "./w2_13r4_support.js";
import {
	CONFIGS,
	callerIdOf,
	cardDigitsInTasksAndAudit,
	digitsInTasksAndAudit,
	type TaskText,
	tasksOf,
} from "./w2_13r5_support.js";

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

/** The call's one callback task, open: the owner is told to call back. */
function expectCallbackTask(all: TaskText[], call_id: string): TaskText {
	const callbacks = all.filter(
		(t) => t.kind === "callback" && t.call_id === call_id,
	);
	expect.soft(callbacks, "one callback task for the call").toHaveLength(1);
	const [task] = callbacks;
	expect.soft(task?.status, "open").toBe("open");
	expect.soft(task?.title ?? "", "titled as a callback").toMatch(/callback/i);
	return task as TaskText;
}

/** Up to the fallback's bounded close taking 12 card digits as the phone (spool mode). */
async function spooledTwelve(config: unknown): Promise<Harness> {
	const x = await openSession({ is_simulated: false, config });
	x.outage.goDown();
	await collect(x.session.greet());
	await speakIn(x.session, "hmm");
	await speakIn(x.session, "no");
	for (let i = 0; i < 5; i++) await speakIn(x.session, "hmm let me think");
	await speakIn(x.session, CARD_TWELVE);
	return x;
}

async function replayList(x: Harness, records: SpoolRecord[]): Promise<void> {
	const report = await replaySpool(new ListingSpool(records), x.services);
	expect(report.failed, "nothing failed").toEqual([]);
}

const ORDERS = [
	"in the middle of the call, then after it (twice)",
	"every attempt in one go after the call",
	"the latest attempt first, after the call",
] as const;

describe("OP-31 (GR-2): no task carries captured digits", () => {
	for (const [label, config] of CONFIGS)
		for (const order of ORDERS)
			test(`OP-31a${config === CANADA && order !== ORDERS[2] ? "" : " regression pin"} (${label}), replayed ${order}: no task or audit payload holds card digits; the callback task is there and the call keeps its caller ID`, async () => {
				const x = await spooledTwelve(config);
				h = x;
				let mirror: FileMirror | undefined;
				if (order === ORDERS[0]) {
					x.outage.goUp();
					tmp = spoolDir("w2-13r5-op31a-");
					mirror = new FileMirror(x, tmp.dir);
					await mirror.sync();
					const first = await replaySpool(mirror.spool, x.services);
					expect(first.imported, "the mid-call replay imported").toBe(1);
					x.outage.goDown();
				}
				await speakIn(x.session, CARD_LAST_GROUP);
				await x.session.end("caller_hangup");
				x.outage.goUp();
				expect(
					x.spool.records.length,
					"more than one attempt (precondition)",
				).toBeGreaterThan(1);
				if (mirror !== undefined) {
					await mirror.sync();
					for (let i = 0; i < 2; i++)
						expect(
							(await replaySpool(mirror.spool, x.services)).failed,
						).toEqual([]);
				} else if (order === ORDERS[1])
					await replayList(x, [...x.spool.records]);
				else await replayList(x, [...x.spool.records].reverse());
				const call = await callByProviderId(x.db, "call-1");
				expect.soft(await cardDigitsInTasksAndAudit(x.db)).toEqual([]);
				expect.soft(await cardDigitsInDatabase(x.db)).toEqual([]);
				expectCallbackTask(await tasksOf(x.db), call.id);
				expect
					.soft(await callerIdOf(x.db, call.id), "the caller ID is kept")
					.toBe(CALLER);
			});

	const UNREADABLE = [
		["12 card digits", CARD_TWELVE],
		["a short ordinary run", "555 01"],
	] as const;
	for (const [label, phone] of UNREADABLE)
		test(`OP-31b (a default country) a captured phone that does not parse, ${label}: the callback task holds none of its digits, says a number could not be read and points to the transcript`, async () => {
			const d = await createTestDeps(CANADA);
			deps = d;
			const report = await replaySpool(
				new ListingSpool([
					{
						spool_id: uuid(0x5310),
						recorded_at: START.toISOString(),
						call: {
							provider: "testvoice",
							provider_call_id: "pc-r5-unreadable",
							from_e164: null,
							to_e164: null,
						},
						captured: { name: "Zorbo Testcaller", phone },
						turns: [
							{
								role: "caller",
								text: `my number is ${phone}`,
								row_id: uuid(0x5311),
							},
						],
						reason: "database_unavailable",
					},
				]),
				d,
			);
			expect(report.failed).toEqual([]);
			const call = await callByProviderId(d.db, "pc-r5-unreadable");
			expect
				.soft(await digitsInTasksAndAudit(d.db, phone.replace(/\D/g, "")))
				.toEqual([]);
			const task = expectCallbackTask(await tasksOf(d.db), call.id);
			expect.soft(task?.body ?? "", "a number was given").toMatch(/number/i);
			expect
				.soft(task?.body ?? "", "points to the transcript")
				.toMatch(/transcript/i);
		});
});
