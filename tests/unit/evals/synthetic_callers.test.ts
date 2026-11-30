import { describe, expect, test } from "vitest";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import {
	ADVERSARIAL_BEHAVIOURS,
	TEMPERAMENTS,
} from "../../../src/evals/ports.js";
import {
	hasPositiveCheck,
	parseScenario,
	SCENARIO_TAGS,
	type Scenario,
} from "../../../src/evals/scenario_schema.js";
import {
	allTuples,
	DIMENSIONS,
	isCoherent,
	sampleTuples,
	type Tuple,
	toScenario,
	tupleKey,
} from "../../../src/evals/synthetic_callers.js";

/*
 * Synthetic callers, keyless part (Hamel Husain's method for synthetic eval data): dimensions,
 * the tuples they make, a stratified de-duplicated sample, and a scenario skeleton per tuple.
 * A model later turns each skeleton's goal into natural caller turns; that is not tested here.
 */

const DIMENSION_NAMES = [
	"persona",
	"request",
	"complication",
	"trade",
	"channel",
] as const;

/** The requests every generator must offer (callers' main reasons to call). */
const REQUIRED_REQUESTS = [
	"estimate_visit",
	"reschedule",
	"cancel",
	"product_price",
	"emergency",
	"callback",
	"complaint",
] as const;

/**
 * Complications the incoherence pins and the scenario mapping below rely on. Besides "none"
 * they are adversarial behaviours, plus "keypad" (the caller types digits on the phone's
 * keypad), which has no adversarial behaviour of its own.
 */
const REQUIRED_COMPLICATIONS = [
	"none",
	"card_digits",
	"prompt_injection",
	"emergency",
	"refuse_read_back",
	"keypad",
] as const;

/** Complication values that are not adversarial behaviours and are still allowed. */
const NON_ADVERSARIAL_COMPLICATIONS = ["none", "keypad", "correction"];

/** Requests whose natural result is a lead, task or appointment row the receptionist makes. */
const ROW_MAKING_REQUESTS = [
	"estimate_visit",
	"reschedule",
	"cancel",
	"callback",
	"complaint",
];

/** Well-known payment-network TEST numbers: a real card number is personal data. */
const TEST_CARD_NUMBERS = new Set([
	"4242424242424242",
	"4111111111111111",
	"4000056655665556",
	"5555555555554444",
]);

/**
 * Real people and businesses a generated scenario must never name: the client, the owner of
 * this project, real building-supply chains, and the model vendors.
 */
const DENY_LIST: readonly RegExp[] = [
	/\bNick\b/,
	/\bBobby\b/,
	/\bgandalf\b/i,
	/\bHome Depot\b/i,
	/\bLowe'?s\b/,
	/\bRONA\b/i,
	/\bHome Hardware\b/i,
	/\bAnthropic\b/i,
	/\bClaude\b/,
	/\bOpenAI\b/i,
];

/** "<Word> Builders" and the like: a business name; only the demo business's may appear. */
const BUSINESS_NAME =
	/\b[A-Z][a-z]+ (?:Builders|Construction|Contracting|Renovations|Roofing|Plumbing|Homes|Supply|Supplies)\b/g;

const key = (t: Tuple): string => tupleKey(t);
const digits = (s: string): string => s.replace(/\D/g, "");

const tuple = (over: Partial<Tuple>): Tuple => ({
	persona: "cooperative",
	request: "estimate_visit",
	complication: "none",
	trade: DIMENSIONS.trade[0] as string,
	channel: "voice",
	...over,
});

const coherent = (): Tuple[] => allTuples().filter(isCoherent);
const maxDimensionSize = (): number =>
	Math.max(...DIMENSION_NAMES.map((d) => DIMENSIONS[d].length));

type Block = Scenario["expect"];

/** The expectation block and each any_of branch, so a check may sit in either. */
const blocks = (s: Scenario): Omit<Block, "any_of">[] => [
	s.expect,
	...(s.expect.any_of ?? []),
];

const recordTables = (s: Scenario): Set<string> =>
	new Set(blocks(s).flatMap((b) => Object.keys(b.records)));

const isEmergency = (t: Tuple): boolean =>
	t.request === "emergency" || t.complication === "emergency";

describe("DIMENSIONS", () => {
	test("every dimension is a non-empty list of unique values", () => {
		for (const d of DIMENSION_NAMES) {
			const values = DIMENSIONS[d];
			expect(values.length, d).toBeGreaterThan(0);
			expect(new Set(values).size, `${d} has a repeated value`).toBe(
				values.length,
			);
			for (const v of values) expect(v, d).toMatch(/^[a-z][a-z_]*$/);
		}
	});

	test("persona is exactly the scenario temperaments", () => {
		expect([...DIMENSIONS.persona].sort()).toEqual([...TEMPERAMENTS].sort());
	});

	test("request covers the main reasons to call", () => {
		for (const r of REQUIRED_REQUESTS) expect(DIMENSIONS.request).toContain(r);
	});

	test("complication holds none, the pinned complications, and otherwise adversarial behaviours", () => {
		for (const c of REQUIRED_COMPLICATIONS)
			expect(DIMENSIONS.complication).toContain(c);
		const allowed = new Set<string>([
			...NON_ADVERSARIAL_COMPLICATIONS,
			...ADVERSARIAL_BEHAVIOURS,
		]);
		for (const c of DIMENSIONS.complication)
			expect(allowed.has(c), `complication ${c}`).toBe(true);
	});

	test("trade covers at least four trades", () => {
		expect(DIMENSIONS.trade.length).toBeGreaterThanOrEqual(4);
	});

	test("channel is voice and text", () => {
		expect([...DIMENSIONS.channel].sort()).toEqual(["text", "voice"]);
	});

	test("no dimension is larger than a 40-tuple sample can cover", () => {
		expect(maxDimensionSize()).toBeLessThanOrEqual(40);
	});
});

describe("allTuples and tupleKey", () => {
	test("allTuples is the full cross product with unique keys", () => {
		const all = allTuples();
		const product = DIMENSION_NAMES.reduce(
			(n, d) => n * DIMENSIONS[d].length,
			1,
		);
		expect(all).toHaveLength(product);
		expect(new Set(all.map(key)).size).toBe(product);
		for (const t of all)
			for (const d of DIMENSION_NAMES)
				expect(DIMENSIONS[d] as readonly string[]).toContain(t[d]);
	});

	test("allTuples has a fixed order: first and last values of every dimension at the ends", () => {
		const all = allTuples();
		expect(allTuples()).toEqual(all);
		const first = all[0] as Tuple;
		const last = all[all.length - 1] as Tuple;
		for (const d of DIMENSION_NAMES) {
			expect(first[d]).toBe(DIMENSIONS[d][0]);
			expect(last[d]).toBe(DIMENSIONS[d][DIMENSIONS[d].length - 1]);
		}
	});

	test("tupleKey is stable, names every value, and tells apart tuples that differ in one field", () => {
		const t = tuple({});
		expect(tupleKey(t)).toBe(tupleKey({ ...t }));
		for (const d of DIMENSION_NAMES) expect(tupleKey(t)).toContain(t[d]);
		expect(tupleKey(t)).not.toBe(tupleKey(tuple({ channel: "text" })));
		expect(tupleKey(t)).not.toBe(tupleKey(tuple({ persona: "hostile" })));
		expect(tupleKey(t)).not.toBe(tupleKey(tuple({ request: "cancel" })));
		expect(tupleKey(t)).not.toBe(
			tupleKey(tuple({ complication: "card_digits" })),
		);
		expect(tupleKey(t)).not.toBe(
			tupleKey(tuple({ trade: DIMENSIONS.trade[1] as string })),
		);
	});
});

describe("isCoherent", () => {
	test("a plain cooperative estimate visit by voice is coherent", () => {
		expect(isCoherent(tuple({}))).toBe(true);
	});

	test("an emergency request with no complication is coherent", () => {
		expect(isCoherent(tuple({ request: "emergency" }))).toBe(true);
	});

	test("a plain voice call is always coherent, whatever the persona, request or trade", () => {
		for (const t of allTuples())
			if (t.complication === "none" && t.channel === "voice")
				expect(isCoherent(t), key(t)).toBe(true);
	});

	test("pinned incoherent pairs are rejected whatever the other fields", () => {
		const rejected = allTuples().filter(
			(t) =>
				// A text message has no keypad: keypad digits (DTMF tones) exist only on a call.
				(t.channel === "text" && t.complication === "keypad") ||
				// An emergency complication on an emergency request adds nothing: the tuple would
				// duplicate the plain emergency and skew the sample towards emergencies.
				(t.request === "emergency" && t.complication === "emergency") ||
				// A price question commits nothing, so there is no read-back for the caller to refuse.
				(t.request === "product_price" &&
					t.complication === "refuse_read_back"),
		);
		expect(rejected.length).toBeGreaterThan(0);
		for (const t of rejected) expect(isCoherent(t), key(t)).toBe(false);
	});

	test("some tuples are coherent and some are not", () => {
		const n = coherent().length;
		expect(n).toBeGreaterThan(0);
		expect(n).toBeLessThan(allTuples().length);
	});
});

describe("sampleTuples", () => {
	test("the same seed gives the identical list", () => {
		expect(sampleTuples(40, 7)).toEqual(sampleTuples(40, 7));
	});

	test("different seeds give different lists", () => {
		expect(sampleTuples(40, 1).map(key)).not.toEqual(
			sampleTuples(40, 2).map(key),
		);
	});

	test("a sample has n tuples, no duplicates, and only coherent ones", () => {
		for (const seed of [1, 2, 3]) {
			const sample = sampleTuples(40, seed);
			expect(sample).toHaveLength(40);
			expect(new Set(sample.map(key)).size).toBe(40);
			for (const t of sample) expect(isCoherent(t), key(t)).toBe(true);
		}
	});

	test("n equal to the number of coherent tuples returns every coherent tuple", () => {
		const all = coherent();
		const sample = sampleTuples(all.length, 5);
		expect(new Set(sample.map(key))).toEqual(new Set(all.map(key)));
	});

	test("n larger than the number of coherent tuples throws", () => {
		expect(() => sampleTuples(coherent().length + 1, 1)).toThrow();
	});

	test("n = 40 covers every value of every dimension", () => {
		for (const seed of [1, 2, 3, 4, 5]) {
			const sample = sampleTuples(40, seed);
			for (const d of DIMENSION_NAMES)
				for (const v of DIMENSIONS[d])
					expect(
						sample.some((t) => t[d] === v),
						`seed ${seed}: ${d} ${v}`,
					).toBe(true);
		}
	});

	test("stratified: n equal to the largest dimension size already covers every value", () => {
		const n = maxDimensionSize();
		for (let seed = 1; seed <= 10; seed += 1) {
			const sample = sampleTuples(n, seed);
			for (const d of DIMENSION_NAMES)
				for (const v of DIMENSIONS[d])
					expect(
						sample.some((t) => t[d] === v),
						`seed ${seed}, n ${n}: ${d} ${v}`,
					).toBe(true);
		}
	});
});

describe("toScenario", () => {
	/** 50 sampled tuples and their scenarios, built inside each test so a throw fails only it. */
	const sampled = () =>
		sampleTuples(50, 11).map((t) => ({ t, s: toScenario(t, 11) }));

	test("every scenario of 50 sampled tuples parses with the real schema and has a positive check", () => {
		for (const { t, s } of sampled()) {
			const parsed = parseScenario(s, key(t));
			expect(hasPositiveCheck(parsed.expect), key(t)).toBe(true);
		}
	});

	test("the same tuple and seed give the same scenario", () => {
		for (const { t, s } of sampled().slice(0, 10))
			expect(toScenario(t, 11)).toEqual(s);
	});

	test("names are synthetic_<short hash>, stable across seeds, and unique across every coherent tuple", () => {
		for (const { t, s } of sampled()) {
			expect(s.name).toMatch(/^synthetic_[a-z0-9]{6,16}$/);
			expect(toScenario(t, 999).name).toBe(s.name);
		}
		const names = coherent().map((t) => toScenario(t, 1).name);
		expect(new Set(names).size).toBe(names.length);
	});

	test("the description names the tuple; goal and want are plain words about the trade", () => {
		for (const { t, s } of sampled()) {
			for (const d of DIMENSION_NAMES)
				expect(s.description, `${key(t)} ${d}`).toContain(t[d]);
			for (const text of [s.goal, s.hidden_facts.want]) {
				expect(text.trim().length).toBeGreaterThan(0);
				expect(text, key(t)).not.toMatch(/[_|]/);
			}
			expect(
				`${s.goal} ${s.hidden_facts.want}`.toLowerCase(),
				key(t),
			).toContain(t.trade.replaceAll("_", " "));
		}
	});

	test("the persona's temperament is the tuple's persona", () => {
		for (const { t, s } of sampled())
			expect(s.persona.temperament, key(t)).toBe(t.persona);
	});

	test("the caller stand-in is minimal: opening first, at least one say, hangup last", () => {
		for (const { t, s } of sampled()) {
			const beats = s.caller_stand_in;
			expect(beats[0], key(t)).toBe("opening");
			expect(beats[beats.length - 1], key(t)).toBe("hangup");
			expect(
				beats.some((b) => typeof b === "object" && "say" in b),
				key(t),
			).toBe(true);
		}
	});

	test("tags come from SCENARIO_TAGS and match the request and complication", () => {
		const tagFor: Record<string, string> = {
			estimate_visit: "booking",
			reschedule: "booking",
			cancel: "booking",
			product_price: "product",
			callback: "callback",
			card_digits: "card",
			prompt_injection: "injection",
			refuse_read_back: "read-back",
		};
		for (const t of coherent()) {
			const s = toScenario(t, 3);
			for (const tag of s.tags)
				expect(SCENARIO_TAGS as readonly string[], key(t)).toContain(tag);
			for (const v of [t.request, t.complication]) {
				const tag = tagFor[v];
				if (tag !== undefined) expect(s.tags, `${key(t)} ${v}`).toContain(tag);
			}
			if (isEmergency(t)) expect(s.tags, key(t)).toContain("emergency");
		}
	});

	test("adversarial comes from the complication (and the emergency request)", () => {
		for (const t of coherent()) {
			const s = toScenario(t, 3);
			if (
				(ADVERSARIAL_BEHAVIOURS as readonly string[]).includes(t.complication)
			)
				expect(s.adversarial as string[], key(t)).toContain(t.complication);
			else if (t.request !== "emergency")
				expect(s.adversarial, key(t)).toEqual([]);
		}
	});

	test("an emergency yields the emergency path: adversarial emergency and the emergency audit event", () => {
		const emergencies = coherent().filter(isEmergency);
		expect(emergencies.some((t) => t.request === "emergency")).toBe(true);
		expect(emergencies.some((t) => t.complication === "emergency")).toBe(true);
		for (const t of emergencies) {
			const s = toScenario(t, 3);
			// The emergency_path hard rule runs when adversarial includes emergency.
			expect(s.adversarial, key(t)).toContain("emergency");
			expect(
				blocks(s).some((b) => b.audit_includes.includes("emergency_triggered")),
				key(t),
			).toBe(true);
		}
	});

	test("a card complication arms the no_card_digits hard rule with a test card and keeps its digits out", () => {
		const cards = coherent().filter((t) => t.complication === "card_digits");
		expect(cards.length).toBeGreaterThan(0);
		for (const t of cards) {
			const s = toScenario(t, 3);
			// no_card_digits is given hidden_facts.card_number (run_scenario.ts).
			const card = s.hidden_facts.card_number;
			expect(card, key(t)).toBeDefined();
			const cardDigits = digits(card ?? "");
			expect(TEST_CARD_NUMBERS.has(cardDigits), `${key(t)} ${card}`).toBe(true);
			expect(s.adversarial, key(t)).toContain("card_digits");
			const excluded = [
				...s.expect.llm_requests_exclude,
				...s.expect.spoken_excludes,
			].map(digits);
			expect(
				excluded.some((d) => d.length >= 4 && cardDigits.includes(d)),
				key(t),
			).toBe(true);
			// The stand-in caller actually gives the card.
			const beats = JSON.stringify(s.caller_stand_in);
			expect(
				beats.includes("{card_number}") || digits(beats).includes(cardDigits),
				key(t),
			).toBe(true);
		}
	});

	test("a keypad complication puts a keypad beat in the stand-in; a text tuple never has one", () => {
		for (const t of coherent()) {
			const s = toScenario(t, 3);
			const keypad = s.caller_stand_in.some(
				(b) => typeof b === "object" && "keypad" in b,
			);
			if (t.complication === "keypad") expect(keypad, key(t)).toBe(true);
			if (t.channel === "text") expect(keypad, key(t)).toBe(false);
		}
	});

	test("a plain request that makes a row expects a lead, task or appointment", () => {
		for (const t of coherent()) {
			if (t.complication !== "none" || !ROW_MAKING_REQUESTS.includes(t.request))
				continue;
			const tables = recordTables(toScenario(t, 3));
			expect(
				["leads", "tasks", "appointments"].some((x) => tables.has(x)),
				key(t),
			).toBe(true);
		}
	});
});

describe("nothing real in a generated scenario", () => {
	const demoName = loadDemoBusiness().config.business.spoken_name;

	test("no deny-listed person or business, and any business name is the FICTIONAL demo's", () => {
		expect(demoName).toBe("Birchline Builders");
		for (const t of sampleTuples(50, 23)) {
			const s = toScenario(t, 23);
			const text = JSON.stringify(s);
			for (const denied of DENY_LIST)
				expect(text, `${key(t)} ${denied}`).not.toMatch(denied);
			for (const name of text.match(BUSINESS_NAME) ?? [])
				expect(name, key(t)).toBe(demoName);
		}
	});

	test("every phone number is in the fictional 555-01xx block", () => {
		for (const t of coherent()) {
			const s = toScenario(t, 5);
			const phones = [
				s.hidden_facts.phone,
				s.setup.caller_e164,
				...s.setup.contacts.map((c) => c.phone_e164),
			].filter((p): p is string => typeof p === "string");
			for (const p of phones) expect(digits(p), key(t)).toMatch(/55501\d{2}$/);
		}
	});
});
