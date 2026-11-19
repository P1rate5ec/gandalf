// HR-4 (Low): a captured phone number withdrawn because it proved to be card digits is mentioned in
// the callback task, in fixed words with no digit: a phone number was given and withdrawn (it
// matched payment-card digits), and the call's transcript is where to look. The same sentence
// whether or not a default country is configured (with one, today's task says instead that a
// phone number "could not be read"); exactly one such sentence per call, also when the same spool
// records are replayed again and when the last group is said again; no digit of the number in a
// task title, body or audit payload. Today, with no default country, the task says nothing.
//
// The reviewer's sequence (as OP-31a): the fallback's bounded close takes twelve card digits as
// the phone, then the caller says the last group and the card is recognised across the turns.
// Card digits are assembled at run time.
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
} from "../../unit/receptionist/support.js";
import {
	CARD_LAST_GROUP,
	CARD_TWELVE,
	callByProviderId,
	FileMirror,
	ListingSpool,
	spoolDir,
} from "./w2_13r_support.js";
import {
	boundedCloseWith,
	MODEL_DOWN,
	speakIn,
	withdrawalsOf,
} from "./w2_13r4_support.js";
import { CONFIGS, cardDigitsInTasksAndAudit } from "./w2_13r5_support.js";

const TWELVE_DIGITS = CARD_TWELVE.replace(/\D/g, "");

let open: Harness[] = [];
let dirs: ReturnType<typeof spoolDir>[] = [];
afterEach(async () => {
	for (const x of open) {
		x.outage.goUp();
		await x.close();
	}
	open = [];
	for (const d of dirs) d.remove();
	dirs = [];
});

/** A body line that says a phone number was given and withdrawn as card digits, with no digit. */
const isWithdrawnLine = (line: string) =>
	/phone number/i.test(line) &&
	/withdrawn/i.test(line) &&
	/card/i.test(line) &&
	/transcript/i.test(line) &&
	!/\d/.test(line);

interface Outcome {
	/** Every body line of the call's callback tasks that mentions a phone number. */
	phone_lines: string[];
	withdrawn_lines: number;
	card_digits: string[];
	twelve_in_tasks: boolean;
}

async function outcomeOf(x: Harness): Promise<Outcome> {
	const call = await callByProviderId(x.db, "call-1");
	const callbacks = (await x.db.select().from(tasks)).filter(
		(t) => t.kind === "callback" && t.callId === call.id,
	);
	expect(callbacks.length, "a callback task exists").toBeGreaterThan(0);
	const lines = callbacks.flatMap((t) => (t.body ?? "").split("\n"));
	const all = await x.db.select().from(tasks);
	return {
		phone_lines: lines.filter((l) => /phone number/i.test(l)),
		withdrawn_lines: lines.filter(isWithdrawnLine).length,
		card_digits: await cardDigitsInTasksAndAudit(x.db),
		twelve_in_tasks: all.some((t) =>
			`${t.title} ${t.body ?? ""}`.replace(/\D/g, "").includes(TWELVE_DIGITS),
		),
	};
}

/** Spool mode from the start, up to the bounded close taking the twelve digits as the phone. */
async function spooledTwelve(config: unknown): Promise<Harness> {
	const x = await openSession({ is_simulated: false, config });
	open.push(x);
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
	"every attempt in one go after the call, then the same records again",
] as const;

async function spooledRun(
	config: unknown,
	order: (typeof ORDERS)[number],
): Promise<Harness> {
	const x = await spooledTwelve(config);
	let mirror: FileMirror | undefined;
	if (order === ORDERS[0]) {
		x.outage.goUp();
		const tmp = spoolDir("w2-hr4-");
		dirs.push(tmp);
		mirror = new FileMirror(x, tmp.dir);
		await mirror.sync();
		expect(
			(await replaySpool(mirror.spool, x.services)).imported,
			"the mid-call replay imported",
		).toBe(1);
		x.outage.goDown();
	}
	await speakIn(x.session, CARD_LAST_GROUP);
	await x.session.end("caller_hangup");
	x.outage.goUp();
	if (mirror !== undefined) {
		await mirror.sync();
		for (let i = 0; i < 2; i++)
			expect((await replaySpool(mirror.spool, x.services)).failed).toEqual([]);
	} else {
		await replayList(x, [...x.spool.records]);
		await replayList(x, [...x.spool.records]);
	}
	return x;
}

/** Database up, model down: the bounded close saves the twelve digits; then the last group. */
async function liveRun(config: unknown, repeats: number): Promise<Harness> {
	const x = await openSession({
		is_simulated: false,
		config,
		steps: MODEL_DOWN,
	});
	open.push(x);
	await collect(x.session.greet());
	await boundedCloseWith(x.session, CARD_TWELVE);
	for (let i = 0; i < repeats; i++) await speakIn(x.session, CARD_LAST_GROUP);
	await x.session.end("caller_hangup");
	expect(
		await withdrawalsOf(x.db),
		"the twelve digits were saved, then withdrawn (precondition)",
	).toBe(1);
	return x;
}

function expectRuled(o: Outcome, label: string): void {
	expect.soft(o.withdrawn_lines, `${label}: one withdrawn sentence`).toBe(1);
	expect.soft(o.card_digits, `${label}: card digits`).toEqual([]);
	expect
		.soft(o.twelve_in_tasks, `${label}: the twelve digits in a task`)
		.toBe(false);
}

describe("HR-4: a number withdrawn as card digits is mentioned in the callback task", () => {
	for (const order of ORDERS)
		test(`HR-4a spool mode, replayed ${order}: the callback task says once, without digits, that a phone number was given and withdrawn as card digits and to see the transcript; the same lines with and without a default country`, async () => {
			const outcomes: Outcome[] = [];
			for (const [label, config] of CONFIGS) {
				const o = await outcomeOf(await spooledRun(config, order));
				expectRuled(o, label);
				outcomes.push(o);
			}
			expect(
				outcomes[0]?.phone_lines,
				"the phone lines, no default country vs. a default country",
			).toEqual(outcomes[1]?.phone_lines);
		});

	for (const repeats of [1, 2])
		test(`HR-4b database up, model down, the last group said ${repeats === 1 ? "once" : "twice"}: the call's callback task says once, without digits, that a phone number was given and withdrawn as card digits; the same lines with and without a default country`, async () => {
			const outcomes: Outcome[] = [];
			for (const [label, config] of CONFIGS) {
				const o = await outcomeOf(await liveRun(config, repeats));
				expectRuled(o, label);
				outcomes.push(o);
			}
			expect(outcomes[0]?.phone_lines).toEqual(outcomes[1]?.phone_lines);
		});

	test("HR-4c the sentence is the same in spool mode and with the database up (shipped config)", async () => {
		const spooled = await outcomeOf(await spooledRun({}, ORDERS[1]));
		const live = await outcomeOf(await liveRun({}, 1));
		const withdrawn = (o: Outcome) => o.phone_lines.filter(isWithdrawnLine);
		expect(withdrawn(spooled), "spool mode").toHaveLength(1);
		expect(withdrawn(live)).toEqual(withdrawn(spooled));
	});
});
