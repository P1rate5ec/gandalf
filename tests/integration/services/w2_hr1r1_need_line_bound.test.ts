// H1R-5 (Low; fix round 1, the coordinator's ruling F5): the callback task's need line is built
// from a bounded prefix of the captured need summary (card redaction first, on what is kept),
// large enough that the visible 2,000-character task text is exactly what it would be for the
// whole summary whenever a number sequence does not run on past the bound. A spool record's
// `need_summary` can be as long as the 16 MiB line cap; the long-number rule costs up to about half
// a second of CPU per megabyte, and card redaction grows with the square of a long spaced digit run
// (found while writing these proofs; see the round's record).
//
// No assertion here reads a clock or a duration. The bound is proved structurally: the modules of
// the two rules (`src/domain/safety/mask_long_numbers.ts` and `redact_card_numbers.ts`, through
// which every importer reaches them, the safety index included) are wrapped by pass-through spies,
// and every text either rule is handed during the import must be at most BOUND characters (the
// record's other texts are short). The behaviour is pinned by equalities: the task body for
// ordinary text followed by a megabyte of filler equals the task body for the same summary cut at
// BOUND, and for the ordinary text alone; a long number straddling the 2,000-character cut, or the
// bound itself, or running on past the bound, leaves no digit visible.
//
// BOUND = 8,192 characters (pinned here): four times the visible task text, so the visible text is
// exact for any summary whose numbers do not shrink it by three quarters, while capping both rules'
// input (card redaction of 8 Ki characters of a spaced digit run is about a second of CPU today; of
// 64 Ki, about a minute). A smaller bound satisfies every test here as long as the equalities hold.
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import type * as MaskModule from "../../../src/domain/safety/mask_long_numbers.js";
import { maskLongNumbers } from "../../../src/domain/safety/mask_long_numbers.js";
import type * as RedactModule from "../../../src/domain/safety/redact_card_numbers.js";
import { redactCardNumbers } from "../../../src/domain/safety/redact_card_numbers.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { MAX_TEXT } from "../../../src/services/tasks.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { callByProviderId, ListingSpool } from "./w2_13r_support.js";
import { uuid } from "./w2_13r4_support.js";
import { tasksOf } from "./w2_13r5_support.js";

// Pass-throughs: the real rules run; only the length of what they are handed is looked at.
vi.mock(
	"../../../src/domain/safety/mask_long_numbers.js",
	async (importActual) => {
		const actual = await importActual<typeof MaskModule>();
		return { ...actual, maskLongNumbers: vi.fn(actual.maskLongNumbers) };
	},
);
vi.mock(
	"../../../src/domain/safety/redact_card_numbers.js",
	async (importActual) => {
		const actual = await importActual<typeof RedactModule>();
		return { ...actual, redactCardNumbers: vi.fn(actual.redactCardNumbers) };
	},
);

const BOUND = 8_192;
const MIB = 1024 * 1024;

// One embedded database for the file (each import is its own call), so start-up cost is paid once.
let deps: TestDeps | undefined;
beforeAll(async () => {
	deps = await createTestDeps();
});
afterAll(async () => {
	await deps?.close();
	deps = undefined;
});
afterEach(() => {
	vi.mocked(maskLongNumbers).mockClear();
	vi.mocked(redactCardNumbers).mockClear();
});

/** Imports one record (a call of its own) whose captured need is `need`; its callback task body. */
let n = 0;
async function bodyFor(need: string): Promise<string> {
	n += 1;
	const d = deps as TestDeps;
	const provider_call_id = `pc-hr1r1-need-${n}`;
	const report = await replaySpool(
		new ListingSpool([
			{
				spool_id: uuid(0x7550 + n),
				recorded_at: START.toISOString(),
				call: {
					provider: "testvoice",
					provider_call_id,
					from_e164: null,
					to_e164: null,
				},
				captured: { need_summary: need },
				turns: [
					{ role: "caller", text: "please call me", row_id: uuid(0x7650 + n) },
				],
				reason: "database_unavailable",
			},
		]),
		d,
	);
	expect(report.failed, "the record imported").toEqual([]);
	const call = await callByProviderId(d.db, provider_call_id);
	const callbacks = (await tasksOf(d.db)).filter(
		(t) => t.kind === "callback" && t.call_id === call.id,
	);
	expect(callbacks, "one callback task").toHaveLength(1);
	return callbacks[0]?.body ?? "";
}

/** Ordinary text of at least `length` characters: words, short numbers, a phone number. */
function ordinary(length: number): string {
	const sentence =
		"The roof over the garage leaks near 2 skylights and the 3/4 inch flashing is loose, call 416 555 0101 after 5:30 about 1,200 square feet. ";
	let text = "";
	while (text.length < length) text += sentence;
	return `${text}Thanks.`;
}

/** `size` characters of filler, made by repeating `unit`. */
const filler = (unit: string, size: number) =>
	unit.repeat(Math.ceil(size / unit.length)).slice(0, size);

/** Digit groups joined by the ruled separators and "and": one number sequence, however long. */
const SEQUENCE = " 1, 2/ 3;(4) +5_6|7 and";

const FILLERS = [
	["prose", " and then some more words about the job"],
	["digits and separators", SEQUENCE],
	["spaces", " "],
] as const;

/** Every digit visible in the task body (the fixed lines hold none). */
const digitsIn = (body: string) => body.match(/\d/g) ?? [];

const longest = (spy: { mock: { calls: unknown[][] } }) =>
	Math.max(0, ...spy.mock.calls.map(([input]) => String(input).length));

describe("H1R-5: the need line's input is bounded before the long-number rule runs", () => {
	test(`F5 neither the long-number rule nor card redaction is handed more than ${BOUND} characters, for ordinary text followed by 1 MiB of filler`, async () => {
		const need = ordinary(3_000) + filler(FILLERS[0][1], MIB);
		await bodyFor(need);
		expect(
			vi.mocked(maskLongNumbers).mock.calls.length,
			"the long-number rule ran on the need",
		).toBeGreaterThan(0);
		expect
			.soft(
				longest(vi.mocked(maskLongNumbers)),
				"the longest text handed to the long-number rule",
			)
			.toBeLessThanOrEqual(BOUND);
		expect
			.soft(
				longest(vi.mocked(redactCardNumbers)),
				"the longest text handed to card redaction",
			)
			.toBeLessThanOrEqual(BOUND);
	});

	for (const [label, unit] of FILLERS)
		test(`F5 PIN ordinary text followed by 1 MiB of ${label}: the task body equals the body for the summary cut at ${BOUND} characters, and for the ordinary text alone`, async () => {
			const text = ordinary(3_000);
			const need = text + filler(unit, MIB);
			const whole = await bodyFor(need);
			expect(whole.length, "the body is the full visible text").toBe(MAX_TEXT);
			expect(whole, "cut at the bound").toBe(
				await bodyFor(need.slice(0, BOUND)),
			);
			expect(whole, "the ordinary text alone").toBe(await bodyFor(text));
		});

	test("F5 PIN a phone number straddling the 2,000-character cut leaves no digit visible, at every offset", async () => {
		const number = "416 555 0101 22";
		// "Need: " is 6 characters; the number starts at body offsets 1980 to 2000.
		for (let at = 1_980; at <= 2_000; at += 4) {
			const lead = filler("word ", at - 6);
			const body = await bodyFor(
				`${lead}${number} more words after it${filler(" tail", 64 * 1024)}`,
			);
			expect.soft(digitsIn(body), `the number at offset ${at}`).toEqual([]);
		}
	});

	test("F5 PIN a number sequence running on past the bound leaves no digit visible", async () => {
		const body = await bodyFor(
			`call${filler(SEQUENCE, BOUND * 2)} then 416 555 0101 tomorrow${filler(" tail", 256 * 1024)}`,
		);
		expect(digitsIn(body), "digits in the task").toEqual([]);
		expect(
			body.startsWith("Need: call [number removed]"),
			body.slice(0, 80),
		).toBe(true);
	});

	test("F5 PIN a phone number straddling the bound itself leaves no digit visible", async () => {
		for (const back of [2, 6, 10]) {
			const lead = filler("word ", BOUND - back);
			const body = await bodyFor(
				`${lead}416 555 0101 after the bound${filler(" tail", 256 * 1024)}`,
			);
			expect.soft(digitsIn(body), `${back} before the bound`).toEqual([]);
		}
	});
});
