// H1R-4 (Low; fix round 1, the coordinator's ruling F4): the withdrawn sentence is for a number
// that was CAPTURED and then withdrawn, not for a candidate that was only read back. The
// reviewer's sequence: a name; "no" (not this line); the twelve card digits, read back as a
// candidate; the last group (the card is recognised across the turns, the candidate is dropped);
// then a real number "416 555 0188"; "yes". No number was captured and then withdrawn: the real
// number is the caller's confirmed number. Under both configurations, the call's callback task
// carries the same phone lines in spool mode (replayed) and with the database up (a phone line is
// a body line naming a "phone number", as HR-4 defines it), and in neither the withdrawn sentence.
// HR-4's own proofs (a CAPTURED number withdrawn: w2_hr4_withdrawn_number.test.ts) are unchanged.
// Card digits are assembled at run time.
import { afterEach, describe, expect, test } from "vitest";
import { WITHDRAWN_PHONE_LINE } from "../../../src/services/withdrawn_phone_note.js";
import { CARD_LAST_GROUP, CARD_TWELVE } from "./w2_13r_support.js";
import { CONFIGS } from "./w2_13r5_support.js";
import {
	closeHarnesses,
	type FallbackRun,
	fallbackRun,
	type Mode,
} from "./w2_hr1r1_support.js";

afterEach(closeHarnesses);

const ANSWERS = [
	"my name is Zorbo Testcaller",
	"no",
	CARD_TWELVE,
	CARD_LAST_GROUP,
	"416 555 0188",
	"yes",
];
const REAL_DIGITS = "4165550188";
const TWELVE_DIGITS = CARD_TWELVE.replace(/\D/g, "");

/** The call's callback task body lines that name a phone number (HR-4's phone lines). */
const phoneLines = (run: FallbackRun): string[] =>
	run.tasks
		.filter((t) => t.kind === "callback")
		.flatMap((t) => t.body.split("\n"))
		.filter((line) => /phone number/i.test(line));

const withdrawnLines = (run: FallbackRun): string[] =>
	run.tasks
		.flatMap((t) => t.body.split("\n"))
		.filter((line) => line === WITHDRAWN_PHONE_LINE || /withdrawn/i.test(line));

const onContact = (run: FallbackRun, digits: string): boolean =>
	run.contacts.some((c) =>
		`${c.e164 ?? ""} ${c.raw ?? ""}`.replace(/\D/g, "").includes(digits),
	);

function expectPrecondition(run: FallbackRun, label: string): void {
	expect
		.soft(
			run.spoken.some((s) => /^I have 4 1 1, 1 1 1, 1 1 1, 1 1 1\./.test(s)),
			`${label}: the twelve digits were read back as a candidate (precondition)`,
		)
		.toBe(true);
	expect
		.soft(onContact(run, TWELVE_DIGITS), `${label}: card digits on a contact`)
		.toBe(false);
}

const run = (mode: Mode, config: unknown) => fallbackRun(mode, ANSWERS, config);

describe("H1R-4: a read-back candidate dropped as card digits is not a withdrawn number", () => {
	for (const [label, config] of CONFIGS) {
		test(`F4 ${label}: spool mode (replayed) carries no withdrawn sentence and the same phone lines as with the database up`, async () => {
			const spooled = await run("spool", config);
			const live = await run("database up", config);
			expectPrecondition(spooled, "spool");
			expectPrecondition(live, "database up");
			expect
				.soft(withdrawnLines(spooled), "spool mode: the withdrawn sentence")
				.toEqual([]);
			expect
				.soft(withdrawnLines(live), "database up: the withdrawn sentence")
				.toEqual([]);
			expect
				.soft(phoneLines(spooled), "phone lines, spool mode vs. database up")
				.toEqual(phoneLines(live));
		});

		test(`F4 PIN ${label}, database up: no withdrawn sentence; the real number is on the contact`, async () => {
			const live = await run("database up", config);
			expectPrecondition(live, "database up");
			expect.soft(withdrawnLines(live)).toEqual([]);
			expect
				.soft(onContact(live, REAL_DIGITS), "the real number on the contact")
				.toBe(true);
		});
	}
});
