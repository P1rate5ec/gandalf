// Fix round 1 of the lane HR-1 to HR-5: pins for review mutations that survived (each passes today
// and fails under its named mutation, recorded in the round's proofs record).
// - M27 (HR-2): the printed refusal has no "and 0 more" tail when nothing is cut.
// - M30 (HR-3): a fallback name ends before a decimal digit of any script (Arabic-Indic, full-width,
//   Devanagari), not only an ASCII one.
// - M34 (HR-5, decision 4 accepted): a RUN of leading "(" or "+" directly before the first group is
//   inside the mark, not only one of them.
import { describe, expect, test } from "vitest";
import {
	describeSchemaBehind,
	SchemaBehindError,
} from "../../../src/cli/open_database.js";
import {
	NUMBER_REMOVED_MARK as M,
	maskLongNumbers,
} from "../../../src/domain/safety/index.js";
import { FallbackConversation } from "../../../src/receptionist/fallback_mode.js";

const MESSAGE =
	"database schema is behind the code; run pnpm db:migrate as the owner role";

describe("M27 PIN: the refusal line's tail", () => {
	test("PIN (M27) every name printed: no 'and N more' tail at all", () => {
		const names = [
			"contacts.phone_raw_verified_at",
			"enum pending_action_status.declined",
		];
		expect(describeSchemaBehind(new SchemaBehindError(names, 2))).toBe(
			`${MESSAGE} (missing: ${names.join(", ")})`,
		);
		expect(describeSchemaBehind(new SchemaBehindError(names))).not.toMatch(
			/\bmore\b/,
		);
	});

	test("PIN (control) names cut: the tail counts the rest", () => {
		expect(describeSchemaBehind(new SchemaBehindError(["a.b", "c.d"], 5))).toBe(
			`${MESSAGE} (missing: a.b, c.d and 3 more)`,
		);
	});
});

/** The fallback's captured name after one name answer (no caller ID, a default country). */
function nameAfter(answer: string): string | undefined {
	const f = new FallbackConversation({
		caller_id: null,
		default_country: "CA",
	});
	f.start("sorry");
	f.handle({ kind: "speech", text: answer });
	return f.captured().name;
}

describe("M30 PIN: a fallback name ends before a decimal digit of any script", () => {
	test("PIN (control) an ASCII digit ends the name", () => {
		expect(nameAfter("Ana 41 Lopez")).toBe("Ana");
	});

	for (const [script, digits] of [
		["Arabic-Indic", "٤١"],
		["full-width", "４１"],
		["Devanagari", "४१"],
	] as const)
		test(`PIN (M30) ${script} digits end the name: "Ana <${script} 41> Lopez" -> "Ana"`, () => {
			expect(nameAfter(`Ana ${digits} Lopez`)).toBe("Ana");
		});
});

describe("M34 PIN: a run of leading marks is inside the mark", () => {
	for (const [label, text, masked] of [
		[
			"'+(' before the first group",
			"call +(416) 555-0101 today",
			`call ${M} today`,
		],
		[
			"'((' before the first group",
			"call ((416)) 555 0101 today",
			`call ${M} today`,
		],
		[
			"'++' before the first group",
			"call ++1 416 555 0101 today",
			`call ${M} today`,
		],
	] as const)
		test(`PIN (M34) ${label}: the whole run is inside the mark`, () => {
			expect(maskLongNumbers(text)).toBe(masked);
		});

	test("PIN (control) one leading '(' is inside the mark", () => {
		expect(maskLongNumbers("call (416) 555-0101 today")).toBe(
			`call ${M} today`,
		);
	});
});
