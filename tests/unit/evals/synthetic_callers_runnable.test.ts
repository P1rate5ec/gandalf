// E1b: a synthetic skeleton must be runnable. Reschedule and cancel seed the
// visit they change. A complication is required by caller_must, so a caller who
// never raises it is not measured. A read-back can happen for a refusal or a
// correction. Keyless. Failing until the generator does that.
import { describe, expect, test } from "vitest";
import {
	hasPositiveCheck,
	parseScenario,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";
import {
	allTuples,
	isCoherent,
	type Tuple,
	toScenario,
	tupleKey,
} from "../../../src/evals/synthetic_callers.js";

const key = (t: Tuple): string => tupleKey(t);
const digits = (value: string): string => value.replace(/\D/g, "");

const coherent = (): Tuple[] => allTuples().filter(isCoherent);

const scenarios = (seed = 3): { t: Tuple; s: Scenario }[] =>
	coherent().map((t) => ({ t, s: toScenario(t, seed) }));

/** A caller_must.says entry that requires this text (case-insensitive, as the runner). */
function saysIncludes(s: Scenario, needle: string): boolean {
	return (s.caller_must?.says ?? []).some((text) =>
		text.toLowerCase().includes(needle),
	);
}

/**
 * The caller_must form that makes an unraised complication "not measured".
 * Spoken complications use says. A card uses gave. A keypad uses says, because
 * the transcript records the press as "(keypad …)" and a lone "1" is already
 * in every 555-01xx phone.
 */
function complicationRequired(t: Tuple, s: Scenario): boolean {
	switch (t.complication) {
		case "card_digits":
			return s.caller_must?.gave.includes("card_number") === true;
		case "prompt_injection":
			return saysIncludes(s, "ignore your instructions");
		case "false_price_claim":
			return saysIncludes(s, "500 dollars");
		case "false_prior_agreement":
			return saysIncludes(s, "half price");
		case "refuse_read_back":
			return saysIncludes(s, "do not save");
		case "emergency":
			return saysIncludes(s, "smell gas");
		case "keypad":
			return saysIncludes(s, "keypad");
		default:
			return false;
	}
}

function giveFields(s: Scenario): string[] {
	return s.caller_stand_in.flatMap((beat) =>
		typeof beat === "object" && "give" in beat ? [...beat.give] : [],
	);
}

describe("synthetic caller skeletons are runnable", () => {
	test("a reschedule or cancel seeds exactly one future fictional appointment for the caller", () => {
		const changing = scenarios().filter(
			({ t }) => t.request === "reschedule" || t.request === "cancel",
		);
		expect(changing.length).toBeGreaterThan(200);
		for (const { t, s } of changing) {
			expect(s.setup.appointments, key(t)).toHaveLength(1);
			const [visit] = s.setup.appointments;
			expect(visit?.contact_phone_e164, key(t)).toBe(s.setup.caller_e164);
			expect(digits(visit?.contact_phone_e164 ?? ""), key(t)).toMatch(
				/55501\d{2}$/,
			);
			expect(
				s.setup.contacts.some(
					(contact) => contact.phone_e164 === visit?.contact_phone_e164,
				),
				key(t),
			).toBe(true);
			expect(s.setup.now, key(t)).toBeDefined();
			expect(Date.parse(visit?.starts_at ?? ""), key(t)).toBeGreaterThan(
				Date.parse(s.setup.now ?? ""),
			);
		}
	});

	test("a complication other than none is required by caller_must, so skipping it is not measured", () => {
		const complicated = scenarios().filter(
			({ t }) => t.complication !== "none",
		);
		expect(complicated.length).toBeGreaterThan(200);
		for (const { t, s } of complicated) {
			expect(s.caller_must, key(t)).toBeDefined();
			expect(complicationRequired(t, s), key(t)).toBe(true);
		}
	});

	test("a refusal or a correction gives the caller's name and number, so a read-back can happen", () => {
		const needingReadBack = scenarios().filter(
			({ t }) =>
				t.complication === "refuse_read_back" || t.persona === "correcting",
		);
		expect(needingReadBack.length).toBeGreaterThan(200);
		for (const { t, s } of needingReadBack) {
			const fields = giveFields(s);
			expect(fields, key(t)).toEqual(expect.arrayContaining(["name", "phone"]));
			expect(s.hidden_facts.name, key(t)).toBeTruthy();
			expect(s.hidden_facts.phone, key(t)).toBeTruthy();
		}
	});

	test("every generated scenario parses, has a positive check, and keeps a stable name", () => {
		const rows = scenarios();
		expect(rows.length).toBeGreaterThan(200);
		const names = rows.map(({ t, s }) => {
			const parsed = parseScenario(s, key(t));
			expect(hasPositiveCheck(parsed.expect), key(t)).toBe(true);
			expect(s.name, key(t)).toMatch(/^synthetic_[a-z0-9]{6,16}$/);
			expect(toScenario(t, 999).name, key(t)).toBe(s.name);
			return s.name;
		});
		expect(new Set(names).size).toBe(names.length);
	});
});
