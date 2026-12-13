import { describe, expect, test } from "vitest";
import {
	applyStyle,
	editSignals,
	effective,
	extractFeatures,
	learn,
	type Observation,
	overridesSchema,
	type Source,
	type StyleParts,
	stripPersonal,
	styleGuidance,
} from "../../../src/domain/style/index.js";

const obs = (source: Source, text: string, before?: string): Observation => {
	const clean = stripPersonal(text);
	const edit =
		before === undefined
			? { removed: [], added: [] }
			: editSignals(stripPersonal(before), clean);
	return { source, features: extractFeatures(clean), ...edit };
};

const BOBBY: readonly Observation[] = [
	obs(
		"approved",
		"Hey Sam, we'll swing by Tuesday. No worries if not. Thanks!",
	),
	obs("approved", "Hey Jo, all done today, no worries. Thanks!"),
	obs(
		"edited",
		"Hey Lee, we'll be there at 9. No worries. Thanks!",
		"Dear Lee, kindly note that we will attend regarding your request at 9. Regards",
	),
	obs(
		"edited",
		"Hey Kim, quick update: we're on track. Thanks!",
		"Dear Kim, kindly be informed regarding the progress. Regards",
	),
];

const OFF: StyleParts = {
	greeting: null,
	sign_off: null,
	formality: "neutral",
	length: "medium",
	emoji: "never",
	phrases: [],
	avoid: [],
};

describe("learning a profile (D-155)", () => {
	test("nothing is learned from fewer than three messages", () => {
		expect(learn(BOBBY.slice(0, 2))).toEqual({});
	});

	test("greeting, sign-off, tone, length, phrases and avoided words come from the messages", () => {
		const learned = learn(BOBBY);
		expect(learned.greeting).toBe("Hey {name},");
		expect(learned.sign_off).toBe("Thanks!");
		expect(learned.formality).toBe("casual");
		expect(learned.length).toBe("short");
		expect(learned.emoji).toBe("never");
		expect(learned.phrases).toContain("no worries");
		expect(learned.avoid).toEqual(
			expect.arrayContaining(["kindly", "regarding", "dear"]),
		);
		// Nothing personal: no customer name, no number.
		const json = JSON.stringify(learned);
		for (const leak of ["Sam", "Jo", "Lee", "Kim", "9"])
			expect(json).not.toContain(leak);
	});

	test("what the owner set wins over what was learned", () => {
		const style = effective(learn(BOBBY), {
			greeting: null,
			sign_off: "Thanks, Bobby",
			formality: "formal",
		});
		expect(style.greeting).toBeNull();
		expect(style.sign_off).toBe("Thanks, Bobby");
		expect(style.formality).toBe("formal");
		expect(style.phrases).toContain("no worries");
	});

	test("owner settings with numbers, links or stray braces are refused", () => {
		expect(overridesSchema.safeParse({ greeting: "Hi {name}," }).success).toBe(
			true,
		);
		expect(overridesSchema.safeParse({ greeting: "Hi {first}," }).success).toBe(
			false,
		);
		expect(
			overridesSchema.safeParse({ sign_off: "Call 555 0100" }).success,
		).toBe(false);
		expect(
			overridesSchema.safeParse({ phrases: ["see www.x.com"] }).success,
		).toBe(false);
		expect(overridesSchema.safeParse({ avoid: ["k1ndly"] }).success).toBe(
			false,
		);
		expect(overridesSchema.safeParse({ colour: "red" }).success).toBe(false);
	});
});

describe("putting the style on code-written words (D-155)", () => {
	const style: StyleParts = {
		...OFF,
		greeting: "Hey {name},",
		sign_off: "Thanks!",
		formality: "casual",
		avoid: ["kindly"],
	};

	test("greeting, sign-off and short forms are added; facts and STOP stay as they were", () => {
		const body =
			"Acme Roofing: your visit is on Tue 14 Jan at 9:00. We will text if anything changes. Reply STOP to opt out.";
		const out = applyStyle(body, style, {
			channel: "sms",
			first_name: "Dana Smith",
		});
		expect(out.body).toBe(
			"Hey Dana, Acme Roofing: your visit is on Tue 14 Jan at 9:00. We'll text if anything changes. Thanks! Reply STOP to opt out.",
		);
		expect(out.changes).toEqual(["contractions", "greeting", "sign_off"]);
	});

	test("a greeting and a sign-off already there are not added again", () => {
		const body = "Hi Dana, all set for Tuesday. Thanks";
		expect(
			applyStyle(body, style, { channel: "sms", first_name: "Dana" }).body,
		).toBe(body);
	});

	test("an email gets its greeting and sign-off on their own lines", () => {
		const out = applyStyle("Your estimate 1042 is attached.", style, {
			channel: "email",
			first_name: null,
		});
		expect(out.body).toBe("Hey,\n\nYour estimate 1042 is attached.\n\nThanks!");
	});

	test("formal spells short forms out; numbers and amounts are never changed", () => {
		const out = applyStyle(
			"We'll be there at 8. Don't worry, it's CAD 1,250.00.",
			{ ...OFF, formality: "formal" },
			{ channel: "sms" },
		);
		expect(out.body).toBe(
			"We will be there at 8. Do not worry, it's CAD 1,250.00.",
		);
	});

	test("a template keeps {{business_name}} first, its placeholders and its STOP wording", () => {
		const body =
			"{{business_name}}: a reminder of our visit on {{visit_time}}. Reply if that no longer works. Reply STOP to opt out.";
		const out = applyStyle(body, style, {
			channel: "sms",
			template: true,
			max_chars: 480,
		});
		expect(out.body).toBe(
			"{{business_name}}: Hey, a reminder of our visit on {{visit_time}}. Reply if that no longer works. Thanks! Reply STOP to opt out.",
		);
	});

	test("a short writer's text stays one text: additions are dropped, last first", () => {
		const body = `${"Your visit is booked. ".repeat(6)}Reply STOP to opt out.`;
		expect(body.length).toBeLessThanOrEqual(160);
		const out = applyStyle(
			body,
			{ ...style, length: "short" },
			{ channel: "sms", first_name: "Dana" },
		);
		expect(out.body.length).toBeLessThanOrEqual(160);
	});

	test("words he avoids are pointed out, never changed by code", () => {
		const out = applyStyle("Kindly reply.", style, { channel: "sms" });
		expect(out.avoided).toEqual(["kindly"]);
		expect(out.body.toLowerCase()).toContain("kindly reply.");
	});

	test("with nothing set the words are unchanged", () => {
		const body = "Your visit is on 14 Jan.";
		expect(applyStyle(body, OFF, { channel: "sms" })).toEqual({
			body,
			changes: [],
			avoided: [],
		});
	});

	test("the guidance for a model is style only and holds no customer data", () => {
		const text = styleGuidance(effective(learn(BOBBY), {}));
		expect(text).toContain('"Hey {name},"');
		expect(text).toContain("never from here");
		expect(text).not.toMatch(/Sam|Lee|Kim|\b9\b/);
	});
});
