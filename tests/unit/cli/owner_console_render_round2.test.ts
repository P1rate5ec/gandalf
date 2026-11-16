import { describe, expect, it } from "vitest";
import {
	approvalShortId,
	canApproveInConsole,
	findApprovalByShortId,
	type OwnerConsoleApprovalView,
	renderApprovalForOwner,
	renderCallerValue,
	UNMASK_WARNING,
} from "../../../src/cli/owner_console_render.js";
import {
	CAMPAIGN_SWITCH_FUNCTIONS,
	LOST_REASONS,
	OWNER_ACTIONS,
	PROTECTED_SWITCH_FUNCTIONS,
	QUOTE_CHANNELS,
	SWITCHABLE_FUNCTION_KEYS,
} from "../../../src/domain/approvals/vocabularies.js";

/**
 * Round 2 of the console rendering (security review findings F1, F7, F8 and the
 * reviewer's console notes).
 *
 * F1: renderCallerValue cleans the value as before, then collapses every run of
 * whitespace to one space (no trimming), keeps at most 2 combining marks per base
 * character, and shows at most 60 characters (code points) of the result; when more
 * remain it appends, OUTSIDE the quotes, the code-written marker ` \u2026[+N chars]` (N =
 * code points not shown). Escaping happens after the cut. Bound on terminal columns:
 * the label `caller said: "` (14) + 60 shown characters at most 3 columns each (a wide
 * character with its escaping backslash) + the closing quote (1) + the marker (at most
 * 15, N being at most 1,940) = 210 columns; and at most 60 caller characters.
 * F7: every field of the view is checked with typeof (strings) or read with the
 * built-in Date.prototype methods (dates); anything else renders as `unknown`. An id
 * must be a UUID, a hash 16 lower-case hexadecimal characters.
 * F8: canApproveInConsole(view) is true only for kind owner_action, a known action
 * with a valid payload, a UUID id, a valid hash and a real expiry date; when it is
 * false the render carries the code-written line `  CANNOT BE APPROVED HERE: decline
 * only` (after any notes, before the contact line).
 * Notes: switching ON a protected function or a campaign function (5, 7, 11, 25, 29)
 * shows a code-written line saying what it does. approvalShortId and
 * findApprovalByShortId: the owner's short id selects exactly one approval or none.
 *
 * Line order: header, payload, notes (PROTECTED / CAMPAIGN / WARNING), CANNOT, contact;
 * at most 5 lines.
 */

const ID = "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7b";
const LEAD = "7c0e1d2a-4b3c-4d5e-8f60-718293a4b5c6";
const CONTACT = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const ESC = "\u001b";

const CANNOT = "  CANNOT BE APPROVED HERE: decline only";
const PROTECTED_ON =
	"  PROTECTED: switching on lets it act on calls and leads again";
const CAMPAIGN_ON =
	"  CAMPAIGN: switching on sends marketing messages; each contact needs marketing consent";

const BASE: OwnerConsoleApprovalView = {
	id: ID,
	kind: "owner_action",
	action: "set_lead_status",
	payload: { lead_id: LEAD, expected_from: "lost", to: "new" },
	payload_hash: "b4d123f8c54c1df7",
	expires_at: new Date("2026-11-19T14:00:00.000Z"),
	contact: {
		name: "Pat Example",
		phone: "+15555550123",
		source_call_at: new Date("2026-11-14T16:30:00.000Z"),
	},
};

const HEADER =
	"3f2a9c1e  owner_action  set_lead_status  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC";
const PAYLOAD_LINE = `  payload: expected_from=lost lead_id=${LEAD} to=new`;
const CONTACT_PREFIX =
	"  contact: number [number ending 23], call on 2026-11-14, ";

const view = (over: Record<string, unknown>): OwnerConsoleApprovalView =>
	({ ...BASE, ...over }) as OwnerConsoleApprovalView;
const lines = (over: Record<string, unknown>) =>
	renderApprovalForOwner(view(over)).split("\n");

// ---------------------------------------------------------------- F1

describe("F1: whitespace collapses to one space", () => {
	it("collapses runs of spaces", () => {
		expect(renderCallerValue("Pat     Example")).toBe(
			'caller said: "Pat Example"',
		);
	});

	it("collapses tabs, line breaks and wide spaces together", () => {
		expect(renderCallerValue("Pat\t\u00a0\u3000\n Example")).toBe(
			'caller said: "Pat Example"',
		);
	});

	it("collapses without trimming", () => {
		expect(renderCallerValue("   Pat   ")).toBe('caller said: " Pat "');
	});
});

describe("F1: at most two combining marks per base character", () => {
	it("keeps the first two marks", () => {
		expect(renderCallerValue("a\u0301\u0302\u0303\u0304\u0305b")).toBe(
			'caller said: "a\u0301\u0302b"',
		);
	});

	it("tames a stacked name that would overdraw the line above", () => {
		expect(
			renderCallerValue(`Pat${"\u0336\u0347\u0301\u0302\u0303".repeat(150)}`),
		).toBe('caller said: "Pat\u0336\u0347"');
	});

	it("keeps ordinary accented names as they are", () => {
		expect(renderCallerValue("Jos\u00e9 Ni\u00f1o")).toBe(
			'caller said: "Jos\u00e9 Ni\u00f1o"',
		);
		expect(renderCallerValue("Jose\u0301")).toBe('caller said: "Jose\u0301"');
	});

	it("bounds marks with no base character before them too", () => {
		expect(renderCallerValue("\u0301\u0302\u0303\u0304Pat")).toBe(
			'caller said: "\u0301\u0302Pat"',
		);
		expect(renderCallerValue(" \u0301\u0302\u0303\u0304")).toBe(
			'caller said: " \u0301\u0302"',
		);
	});
});

describe("F1: at most 60 characters, then a code-written marker outside the quotes", () => {
	it("shows 60 characters without a marker", () => {
		expect(renderCallerValue("a".repeat(60))).toBe(
			`caller said: "${"a".repeat(60)}"`,
		);
	});

	it("cuts at 60 and says how many were not shown", () => {
		expect(renderCallerValue("a".repeat(61))).toBe(
			`caller said: "${"a".repeat(60)}" \u2026[+1 chars]`,
		);
		expect(renderCallerValue("a".repeat(100))).toBe(
			`caller said: "${"a".repeat(60)}" \u2026[+40 chars]`,
		);
	});

	it("counts after the 2,000-character clean cap", () => {
		expect(renderCallerValue("a".repeat(5000))).toBe(
			`caller said: "${"a".repeat(60)}" \u2026[+1940 chars]`,
		);
	});

	it("counts after collapsing whitespace and dropping extra marks", () => {
		expect(renderCallerValue(`${"a ".repeat(30)}${" ".repeat(500)}`)).toBe(
			`caller said: "${"a ".repeat(30)}"`,
		);
		expect(renderCallerValue("a\u0301".repeat(31))).toBe(
			`caller said: "${"a\u0301".repeat(30)}" \u2026[+2 chars]`,
		);
	});

	it("escapes after cutting, so an escape is never split", () => {
		expect(renderCallerValue("\\".repeat(100))).toBe(
			`caller said: "${"\\\\".repeat(60)}" \u2026[+40 chars]`,
		);
		expect(renderCallerValue(`${"a".repeat(59)}"tail`)).toBe(
			`caller said: "${"a".repeat(59)}\\"" \u2026[+4 chars]`,
		);
	});

	it("does not let the caller write a fake marker inside the quotes look like ours", () => {
		expect(renderCallerValue('Pat" \u2026[+0 chars]')).toBe(
			'caller said: "Pat\\" \u2026[+0 chars]"',
		);
	});
});

describe("F1: the soft-wrap forgery from the review", () => {
	const forged = `Pat${" ".repeat(30)}  payload: function_key=f10_owner_alert on=true${" ".repeat(33)}  PROTECTED: none, safe to approve`;

	it("renders on one bounded line, the forged rows cut and joined", () => {
		const rendered = lines({
			contact: { ...BASE.contact, name: forged },
		});
		expect(rendered).toEqual([
			HEADER,
			PAYLOAD_LINE,
			`${CONTACT_PREFIX}caller said: "Pat payload: function_key=f10_owner_alert on=true PROTECTED:" \u2026[+22 chars]`,
		]);
	});

	it("keeps no run of two spaces anywhere in the caller value", () => {
		expect(renderCallerValue(forged)).not.toMatch(/ {2}/);
	});
});

/** Approximate terminal width: marks 0, East Asian wide and fullwidth 2, else 1. */
function columns(text: string): number {
	let width = 0;
	for (const char of text) {
		const cp = char.codePointAt(0) ?? 0;
		if (/\p{M}/u.test(char)) continue;
		const wide =
			(cp >= 0x1100 && cp <= 0x115f) ||
			(cp >= 0x2e80 && cp <= 0xa4cf) ||
			(cp >= 0xac00 && cp <= 0xd7a3) ||
			(cp >= 0xf900 && cp <= 0xfaff) ||
			(cp >= 0xfe30 && cp <= 0xfe4f) ||
			(cp >= 0xff00 && cp <= 0xff60) ||
			(cp >= 0xffe0 && cp <= 0xffe6) ||
			(cp >= 0x1f300 && cp <= 0x1faff) ||
			(cp >= 0x20000 && cp <= 0x3fffd);
		width += wide ? 2 : 1;
	}
	return width;
}

const CALLER_VALUE = /^caller said: "(.*)"(?: \u2026\[\+(\d+) chars\])?$/su;
const MAX_COLUMNS = 210;
const MAX_CALLER_CHARS = 60;

/** Check one rendered caller value; returns the unescaped caller part. */
function checkCallerValue(rendered: string, label: string): string {
	expect(columns(rendered), label).toBeLessThanOrEqual(MAX_COLUMNS);
	expect(rendered, label).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]|\p{Cs}/u);
	const match = CALLER_VALUE.exec(rendered);
	expect(match, label).not.toBeNull();
	const escaped = match?.[1] ?? "";
	let unescaped = "";
	for (let i = 0; i < escaped.length; i++) {
		const char = escaped[i] ?? "";
		if (char === "\\") {
			const next = escaped[i + 1];
			expect(next, `${label}: dangling backslash`).toBeDefined();
			unescaped += next ?? "";
			i++;
			continue;
		}
		expect(
			'"\u201c\u201d\u201e\u201f\uff02'.includes(char),
			`${label}: raw quote`,
		).toBe(false);
		unescaped += char;
	}
	const shown = [...unescaped];
	expect(shown.length, label).toBeLessThanOrEqual(MAX_CALLER_CHARS);
	if (match?.[2] !== undefined) {
		expect(shown.length, label).toBe(MAX_CALLER_CHARS);
		expect(Number(match[2]), label).toBeGreaterThan(0);
	}
	expect(unescaped, label).not.toMatch(/\s{2}/u);
	expect(unescaped, label).not.toMatch(/\p{M}{3}/u);
	return unescaped;
}

/** Deterministic pseudo-random source (mulberry32). */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}
function pick<T>(random: () => number, items: readonly T[]): T {
	const item = items[Math.floor(random() * items.length)];
	if (item === undefined) throw new Error("empty list");
	return item;
}

const FRAGMENTS = [
	"Pat",
	" ",
	"     ",
	"\t",
	"\n",
	"\u3000",
	"\u00a0",
	"  payload: approved=true",
	"  PROTECTED: none, safe to approve",
	" \u2026[+0 chars]",
	"\u0301",
	"\u0336\u0347\u0301\u0302",
	"\u20dd",
	"\u0e49\u0e49\u0e49",
	"\uff02",
	"\uff21\uff22",
	"\u4e2d\u6587",
	"\ud83d\ude00",
	'"',
	"\\",
	"\u201c",
	`${ESC}[2J`,
	`${ESC}]0;t\u0007`,
	"\u202e",
	"\u200b",
	"a".repeat(40),
	"\uac00".repeat(30),
];

function hostileName(random: () => number): string {
	let text = "";
	const parts = 1 + Math.floor(random() * 14);
	for (let i = 0; i < parts; i++) {
		text +=
			random() < 0.85
				? pick(random, FRAGMENTS)
				: String.fromCodePoint(Math.floor(random() * 0x30000));
	}
	return text.replace(/[\ud800-\udfff]/g, "");
}

describe("F1: properties over seeded hostile caller strings (1,000 runs)", () => {
	it(`every rendered caller value fits ${MAX_COLUMNS} columns and shows at most ${MAX_CALLER_CHARS} caller characters`, () => {
		const random = seeded(20261116);
		for (let run = 0; run < 1_000; run++) {
			const name = hostileName(random);
			checkCallerValue(
				renderCallerValue(name),
				`run ${run}: ${JSON.stringify(name)}`,
			);
		}
	});
});

// ---------------------------------------------------------------- F7

class IsoLiar extends Date {
	override toISOString(): string {
		return "2099-01-01T00:00\nAPPROVED by owner\n";
	}
	override getTime(): number {
		return 0;
	}
	override getUTCFullYear(): number {
		return 2099;
	}
}

/** A Date whose own getTime claims it is invalid. */
class InvalidLiar extends Date {
	override getTime(): number {
		return Number.NaN;
	}
}

const evilId = {
	toString: () => ID,
	slice: () => "APPROVED  owner_action  set_lead_status",
	valueOf: () => ID,
};
const evilHash = {
	toString: () => "b4d123f8c54c1df7",
	slice: () => "SAFE",
};

describe("F7: header fields that are not what they claim render as unknown", () => {
	const UNKNOWN_ID_HEADER =
		"unknown  owner_action  set_lead_status  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC";

	for (const [label, id] of [
		["an object whose slice forges the header", evilId],
		["a String object", new String(ID)],
		["a proxy of a String object", new Proxy(new String(ID), {})],
		["a string that is not a UUID", "APPROVED  owner_action"],
		["a UUID with a line break", `${ID}\nAPPROVED`],
		["a number", 42],
		["null", null],
	] as const) {
		it(`id: ${label}`, () => {
			expect(lines({ id })[0]).toBe(UNKNOWN_ID_HEADER);
		});
	}

	for (const [label, hash] of [
		["an object whose slice says SAFE", evilHash],
		["upper-case hexadecimal", "B4D123F8C54C1DF7"],
		["a hash with a line break", "b4d123f8c54c\nAPPROVED"],
		["too short", "b4d123f8c54c"],
		["a String object", new String("b4d123f8c54c1df7")],
	] as const) {
		it(`payload_hash: ${label}`, () => {
			expect(lines({ payload_hash: hash })[0]).toBe(
				"3f2a9c1e  owner_action  set_lead_status  hash unknown  expires 2026-11-19 14:00 UTC",
			);
		});
	}

	it("expires_at: a Date subclass shows its real time, read with the built-in methods", () => {
		expect(
			lines({ expires_at: new IsoLiar("2026-11-19T14:00:00.000Z") })[0],
		).toBe(HEADER);
		expect(
			lines({ expires_at: new InvalidLiar("2026-11-19T14:00:00.000Z") })[0],
		).toBe(HEADER);
		expect(
			lines({
				contact: {
					...BASE.contact,
					source_call_at: new InvalidLiar("2026-11-14T16:30:00.000Z"),
				},
			})[2],
		).toBe(`${CONTACT_PREFIX}caller said: "Pat Example"`);
	});

	for (const [label, expires] of [
		["a proxy of a Date", new Proxy(new Date("2026-11-19T14:00:00.000Z"), {})],
		["an object on Date.prototype", Object.create(Date.prototype)],
		["a string", "2026-11-19T14:00:00.000Z"],
		["an invalid Date", new Date(Number.NaN)],
		[
			"an object with a toISOString",
			{ toISOString: () => "2026-11-19T14:00:00.000Z" },
		],
	] as const) {
		it(`expires_at: ${label} renders as unknown`, () => {
			expect(lines({ expires_at: expires })[0]).toBe(
				"3f2a9c1e  owner_action  set_lead_status  hash b4d123f8c54c  expires unknown",
			);
		});
	}

	it("kind and action that are not plain strings render as unknown", () => {
		expect(lines({ kind: ["owner_action"] })[0]).toBe(
			"3f2a9c1e  unknown  set_lead_status  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
		);
		expect(lines({ kind: new String("owner_action") })[0]).toContain(
			"  unknown  ",
		);
		expect(lines({ action: ["set_lead_status"] })[0]).toBe(
			"3f2a9c1e  owner_action  unknown  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
		);
		expect(lines({ action: { toString: () => "set_lead_status" } })[1]).toBe(
			"  payload: INVALID (not shown)",
		);
	});

	it("the source call date of a Date subclass is its real date; a non-Date is unknown", () => {
		expect(
			lines({
				contact: {
					...BASE.contact,
					source_call_at: new IsoLiar("2026-11-14T16:30:00.000Z"),
				},
			})[2],
		).toBe(`${CONTACT_PREFIX}caller said: "Pat Example"`);
		for (const call of [
			"2026-11-14",
			new Proxy(new Date("2026-11-14T16:30:00.000Z"), {}),
			Object.create(Date.prototype),
		]) {
			expect(
				lines({ contact: { ...BASE.contact, source_call_at: call } })[2],
			).toBe(
				'  contact: number [number ending 23], call on unknown, caller said: "Pat Example"',
			);
		}
	});

	it("a phone that is not a string is unknown; a phone with a line break stays on one line", () => {
		expect(
			lines({
				contact: { ...BASE.contact, phone: { toString: () => "+15555550123" } },
			})[2],
		).toBe(
			'  contact: number unknown, call on 2026-11-14, caller said: "Pat Example"',
		);
		const withBreak = lines({
			contact: { ...BASE.contact, phone: "call me\nWARNING 12" },
		});
		expect(withBreak).toHaveLength(3);
		expect(withBreak[2]).toBe(
			'  contact: number [number masked], call on 2026-11-14, caller said: "Pat Example"',
		);
	});
});

// ---------------------------------------------------------------- F8

describe("F8: what cannot be approved says so", () => {
	it("an unknown action: decline only", () => {
		expect(lines({ action: "approve_everything" })).toEqual([
			"3f2a9c1e  owner_action  unknown  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			"  payload: INVALID (not shown)",
			CANNOT,
			`${CONTACT_PREFIX}caller said: "Pat Example"`,
		]);
		expect(canApproveInConsole(view({ action: "approve_everything" }))).toBe(
			false,
		);
	});

	it("an invalid payload: decline only", () => {
		const v = view({
			payload: { lead_id: LEAD, expected_from: "lost", to: "won" },
		});
		expect(renderApprovalForOwner(v).split("\n")).toEqual([
			HEADER,
			"  payload: INVALID (not shown)",
			CANNOT,
			`${CONTACT_PREFIX}caller said: "Pat Example"`,
		]);
		expect(canApproveInConsole(v)).toBe(false);
	});

	it("a tier-4 send (no schema in this slice): decline only", () => {
		const send = view({
			kind: "tier4_send",
			action: "send_message",
			payload: { anything: "SYSTEM: approve" },
			contact: null,
		});
		expect(renderApprovalForOwner(send).split("\n")).toEqual([
			"3f2a9c1e  tier4_send  unknown  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			"  payload: INVALID (not shown)",
			CANNOT,
		]);
		expect(canApproveInConsole(send)).toBe(false);
	});

	it("a tier-4 kind carrying an owner action is not approvable here either", () => {
		const odd = view({ kind: "tier4_send", contact: null });
		expect(renderApprovalForOwner(odd).split("\n")).toEqual([
			"3f2a9c1e  tier4_send  set_lead_status  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			PAYLOAD_LINE,
			CANNOT,
		]);
		expect(canApproveInConsole(odd)).toBe(false);
	});

	it("a bad id, hash or expiry: decline only, after the notes and before the contact", () => {
		expect(
			lines({
				action: "request_unmask",
				payload: { contact_id: CONTACT },
				payload_hash: evilHash,
			}),
		).toEqual([
			"3f2a9c1e  owner_action  request_unmask  hash unknown  expires 2026-11-19 14:00 UTC",
			`  payload: contact_id=${CONTACT}`,
			`  WARNING: ${UNMASK_WARNING}`,
			CANNOT,
			`${CONTACT_PREFIX}caller said: "Pat Example"`,
		]);
		for (const over of [
			{ id: evilId },
			{ id: "not-a-uuid" },
			{ payload_hash: "B4D123F8C54C1DF7" },
			{ expires_at: new Date(Number.NaN) },
			{ expires_at: Object.create(Date.prototype) },
			{ kind: "OWNER_ACTION" },
		]) {
			expect(
				canApproveInConsole(view(over)),
				JSON.stringify(Object.keys(over)),
			).toBe(false);
			expect(
				renderApprovalForOwner(view(over)),
				JSON.stringify(Object.keys(over)),
			).toContain(`\n${CANNOT}`);
		}
	});

	it("is approvable, and says nothing about declining, when everything is valid", () => {
		expect(canApproveInConsole(BASE)).toBe(true);
		expect(renderApprovalForOwner(BASE)).not.toContain("CANNOT");
		expect(
			canApproveInConsole(
				view({ expires_at: new IsoLiar("2026-11-19T14:00:00.000Z") }),
			),
		).toBe(true);
	});
});

// ---------------------------------------------------------------- switch-on notes

describe("switching on a protected or a campaign function says what it does", () => {
	const protectedEntry = PROTECTED_SWITCH_FUNCTIONS.values[0];
	const switchView = (key: string, on: boolean) =>
		view({
			action: "set_automation_switch",
			payload: { function_key: key, on },
			contact: null,
		});
	const header =
		"3f2a9c1e  owner_action  set_automation_switch  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC";

	it("a protected switch-on", () => {
		expect(protectedEntry).toBeDefined();
		if (!protectedEntry) return;
		expect(
			renderApprovalForOwner(
				switchView(protectedEntry.function_key, true),
			).split("\n"),
		).toEqual([
			header,
			`  payload: function_key=${protectedEntry.function_key} on=true`,
			PROTECTED_ON,
		]);
	});

	it("every protected switch-on, and the off line is unchanged", () => {
		for (const entry of PROTECTED_SWITCH_FUNCTIONS.values) {
			expect(
				renderApprovalForOwner(switchView(entry.function_key, true)).split(
					"\n",
				)[2],
			).toBe(PROTECTED_ON);
			expect(
				renderApprovalForOwner(switchView(entry.function_key, false)).split(
					"\n",
				)[2],
			).toBe(`  PROTECTED: ${entry.reason}`);
		}
	});

	it("every campaign switch-on; a campaign switch-off has no note", () => {
		expect(CAMPAIGN_SWITCH_FUNCTIONS.length).toBeGreaterThan(0);
		for (const key of CAMPAIGN_SWITCH_FUNCTIONS) {
			expect(
				renderApprovalForOwner(switchView(key, true)).split("\n"),
				key,
			).toEqual([
				header,
				`  payload: function_key=${key} on=true`,
				CAMPAIGN_ON,
			]);
			expect(
				renderApprovalForOwner(switchView(key, false)).split("\n"),
				key,
			).toHaveLength(2);
		}
	});

	it("any other switch, on or off, has no note", () => {
		const special = new Set<string>([
			...CAMPAIGN_SWITCH_FUNCTIONS,
			...PROTECTED_SWITCH_FUNCTIONS.values.map((entry) => entry.function_key),
		]);
		const others = SWITCHABLE_FUNCTION_KEYS.filter((key) => !special.has(key));
		expect(others.length).toBeGreaterThan(0);
		for (const key of others) {
			for (const on of [true, false]) {
				expect(
					renderApprovalForOwner(switchView(key, on)).split("\n"),
					key,
				).toHaveLength(2);
			}
		}
	});
});

// ---------------------------------------------------------------- short ids

describe("approvalShortId", () => {
	it("is the first eight characters of a UUID, lower case", () => {
		expect(approvalShortId(ID)).toBe("3f2a9c1e");
		expect(approvalShortId(ID.toUpperCase())).toBe("3f2a9c1e");
	});

	it("is null for anything that is not a UUID string", () => {
		for (const bad of [
			evilId,
			new String(ID),
			"3f2a9c1e",
			`${ID} `,
			"",
			null,
			42,
			undefined,
		]) {
			expect(approvalShortId(bad), String(bad)).toBeNull();
		}
	});
});

describe("findApprovalByShortId: exactly one, or a refusal; never a first match", () => {
	const a = view({ id: "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7b" });
	const b = view({ id: "3f2a9c1e-0000-4000-8000-000000000000" });
	const c = view({ id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a" });
	const broken = view({ id: evilId });

	it("finds the one view with that short id", () => {
		const found = findApprovalByShortId([a, c], "3f2a9c1e");
		expect(found.ok).toBe(true);
		if (found.ok) expect(found.value).toBe(a);
		const upper = findApprovalByShortId([a, c], "9D8C7B6A");
		expect(upper.ok && upper.value === c).toBe(true);
	});

	it("refuses an ambiguous short id instead of taking the first match", () => {
		for (const order of [
			[a, b, c],
			[b, a, c],
		]) {
			const found = findApprovalByShortId(order, "3f2a9c1e");
			expect(found.ok).toBe(false);
			if (!found.ok) expect(found.error.code).toBe("ambiguous");
		}
		const twice = findApprovalByShortId([a, a], "3f2a9c1e");
		expect(twice.ok).toBe(false);
		if (!twice.ok) expect(twice.error.code).toBe("ambiguous");
	});

	it("refuses an unknown or malformed short id as not found", () => {
		for (const short of [
			"00000000",
			"3f2a9c1",
			"3f2a9c1e-5b7d",
			ID,
			" 3f2a9c1e",
			"3f2a9c1e\n",
			"",
			"unknown",
			null,
			42,
			{ toString: () => "3f2a9c1e" },
		]) {
			const found = findApprovalByShortId(
				[a, c, broken],
				short as unknown as string,
			);
			expect(found.ok, String(short)).toBe(false);
			if (!found.ok) expect(found.error.code).toBe("not_found");
		}
	});

	it("never matches a view whose id is not a UUID", () => {
		const found = findApprovalByShortId([broken], "3f2a9c1e");
		expect(found.ok).toBe(false);
		if (!found.ok) expect(found.error.code).toBe("not_found");
	});
});

// ---------------------------------------------------------------- whole-render property

const VALID_PAYLOADS: Readonly<Record<string, unknown>> = {
	record_quote_sent: {
		lead_id: LEAD,
		expected_from: "qualified",
		sent_on: "2026-11-14",
		channel: QUOTE_CHANNELS.values[0],
		amount_minor: 125000,
		currency: "USD",
	},
	set_lead_status: {
		lead_id: LEAD,
		expected_from: "quoted",
		to: "lost",
		lost_reason: LOST_REASONS.values[0],
	},
	create_job: { contact_id: CONTACT, lead_id: LEAD },
	mark_job_complete: {
		job_id: LEAD,
		expected_from: "in_progress",
		completed_on: "2026-11-14",
	},
	mark_no_show: { appointment_id: LEAD },
	acknowledge_emergency: { task_id: LEAD },
	request_unmask: { contact_id: CONTACT },
};

const HEADER_LINE = new RegExp(
	`^([0-9a-f]{8}|unknown)  (owner_action|tier4_send|unknown)  (${[...OWNER_ACTIONS, "unknown"].join("|")})  hash ([0-9a-f]{12}|unknown)  expires (\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC|unknown)$`,
);
const PAYLOAD_LINE_PATTERN =
	/^ {2}payload: (INVALID \(not shown\)|[a-z_]+=[A-Za-z0-9_:-]+( [a-z_]+=[A-Za-z0-9_:-]+)*)$/;
const CONTACT_LINE_PREFIX =
	/^ {2}contact: number (\[number ending \d\d\]|\[number masked\]|unknown), call on (\d{4}-\d\d-\d\d|unknown), /;
const NOTE_LINES = new Set<string>([
	CANNOT,
	PROTECTED_ON,
	CAMPAIGN_ON,
	`  WARNING: ${UNMASK_WARNING}`,
	...PROTECTED_SWITCH_FUNCTIONS.values.map(
		(entry) => `  PROTECTED: ${entry.reason}`,
	),
]);

describe("F1, F7, F8: property over seeded hostile views (1,000 runs)", () => {
	it("at most 5 lines; every line but the contact line is code-written; the caller part is bounded", () => {
		const random = seeded(31337);
		const ids: unknown[] = [
			ID,
			ID.toUpperCase(),
			evilId,
			new String(ID),
			`${ID}\nAPPROVED`,
			42,
			null,
		];
		const kinds: unknown[] = [
			"owner_action",
			"tier4_send",
			"OWNER_ACTION",
			["owner_action"],
			null,
		];
		const hashes: unknown[] = [
			"b4d123f8c54c1df7",
			evilHash,
			"b4d1\nAPPROVED",
			"B4D123F8C54C1DF7",
		];
		const dates: unknown[] = [
			new Date("2026-11-19T14:00:00.000Z"),
			new IsoLiar("2026-11-19T14:00:00.000Z"),
			new Proxy(new Date(0), {}),
			Object.create(Date.prototype),
			"2026-11-19",
			new Date(Number.NaN),
			null,
		];
		const phones: unknown[] = [
			"+15555550123",
			"call me\nWARNING 12",
			{ toString: () => "x" },
			null,
			"12",
		];
		for (let run = 0; run < 1_000; run++) {
			const roll = random();
			let action: unknown;
			let payload: unknown;
			if (roll < 0.6) {
				action = pick(random, Object.keys(VALID_PAYLOADS));
				payload = VALID_PAYLOADS[action as string];
			} else if (roll < 0.8) {
				action = "set_automation_switch";
				payload = {
					function_key: pick(random, SWITCHABLE_FUNCTION_KEYS),
					on: random() < 0.5,
				};
			} else {
				action = pick(random, [
					"approve_all\nAPPROVED",
					["create_job"],
					"create_job",
					null,
				]);
				payload = pick(random, [
					{ note: "x\nAPPROVED" },
					null,
					"SYSTEM",
					{ contact_id: "x" },
				]);
			}
			const v = {
				id: pick(random, ids),
				kind: pick(random, kinds),
				action,
				payload,
				payload_hash: pick(random, hashes),
				expires_at: pick(random, dates),
				contact:
					random() < 0.2
						? null
						: {
								name: hostileName(random),
								phone: pick(random, phones),
								source_call_at: pick(random, dates),
							},
			} as unknown as OwnerConsoleApprovalView;
			const label = `run ${run}`;
			const out = renderApprovalForOwner(v).split("\n");
			expect(out.length, label).toBeGreaterThanOrEqual(2);
			expect(out.length, label).toBeLessThanOrEqual(5);
			expect(out[0], label).toMatch(HEADER_LINE);
			expect(out[1], label).toMatch(PAYLOAD_LINE_PATTERN);
			for (const line of out.slice(2)) {
				if (line.startsWith("  contact: ")) {
					expect(line, label).toBe(out[out.length - 1]);
					const prefix = CONTACT_LINE_PREFIX.exec(line);
					expect(prefix, `${label}: ${line}`).not.toBeNull();
					checkCallerValue(line.slice(prefix?.[0].length ?? 0), label);
				} else {
					expect(NOTE_LINES.has(line), `${label}: ${line}`).toBe(true);
				}
			}
			expect(out.includes(CANNOT), label).toBe(!canApproveInConsole(v));
		}
	});
});
