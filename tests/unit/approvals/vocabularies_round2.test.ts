import { describe, expect, it } from "vitest";
import { APPROVAL_ACTORS } from "../../../src/domain/approvals/states.js";
import {
	APPROVAL_KINDS,
	APPROVAL_STATES,
	CAMPAIGN_SWITCH_FUNCTIONS,
	LOST_REASONS,
	OWNER_ACTIONS,
	PROTECTED_SWITCH_FUNCTIONS,
	QUOTE_CHANNELS,
	SWITCHABLE_FUNCTION_KEYS,
} from "../../../src/domain/approvals/vocabularies.js";
import { AUTOMATION_FUNCTIONS } from "../../../src/domain/automations/registry.js";
import { JOB_STATUSES } from "../../../src/domain/jobs/machine.js";

/**
 * Round 2, finding F9 and the reviewer's console notes.
 *
 * The protected-switch list is pinned by function NUMBER, looked up in the automation
 * registry, so a renumbering or a wrong key fails here: exactly 10, 1, 26, 6, 21, 30,
 * 19, 17 and 16 (owner tool server specification, section 2 and default 5). The
 * campaign functions, whose switch-on the console explains, are exactly 5, 7, 11, 25
 * and 29. Every exported vocabulary and list is frozen, deeply: a write throws (ES
 * modules are strict mode) and nothing changes.
 */

const PROTECTED_NUMBERS = [10, 1, 26, 6, 21, 30, 19, 17, 16];
const CAMPAIGN_NUMBERS = [5, 7, 11, 25, 29];

const keyOf = (switchKey: string): string =>
	switchKey.replace(/^automations\./, "").replace(/\.enabled$/, "");

function numberOfKey(functionKey: string): number | undefined {
	const matches = AUTOMATION_FUNCTIONS.filter(
		(fn) => keyOf(fn.switch.key) === functionKey,
	);
	return matches.length === 1 ? matches[0]?.number : undefined;
}

const sorted = (numbers: readonly (number | undefined)[]) =>
	[...numbers].sort((a, b) => (a ?? -1) - (b ?? -1));

describe("the protected-switch list, by registry number", () => {
	it("covers exactly functions 10, 1, 26, 6, 21, 30, 19, 17 and 16", () => {
		const numbers = PROTECTED_SWITCH_FUNCTIONS.values.map((entry) =>
			numberOfKey(entry.function_key),
		);
		expect(numbers).not.toContain(undefined);
		expect(sorted(numbers)).toEqual(sorted(PROTECTED_NUMBERS));
		expect(PROTECTED_SWITCH_FUNCTIONS.values).toHaveLength(9);
	});

	it("is still marked pending_bobby (question f)", () => {
		expect(PROTECTED_SWITCH_FUNCTIONS.status).toBe("pending_bobby");
	});
});

describe("the campaign-switch list, by registry number", () => {
	it("covers exactly functions 5, 7, 11, 25 and 29", () => {
		const numbers = CAMPAIGN_SWITCH_FUNCTIONS.map(numberOfKey);
		expect(numbers).not.toContain(undefined);
		expect(sorted(numbers)).toEqual(sorted(CAMPAIGN_NUMBERS));
		expect(CAMPAIGN_SWITCH_FUNCTIONS).toHaveLength(5);
	});

	it("names only switchable keys, none of them protected", () => {
		const protectedKeys = new Set<string>(
			PROTECTED_SWITCH_FUNCTIONS.values.map((entry) => entry.function_key),
		);
		for (const key of CAMPAIGN_SWITCH_FUNCTIONS) {
			expect(SWITCHABLE_FUNCTION_KEYS as readonly string[]).toContain(key);
			expect(protectedKeys.has(key), key).toBe(false);
		}
	});
});

/** Every array and object reachable from a value, the value included. */
function reachable(value: unknown, seen = new Set<object>()): object[] {
	if (value === null || typeof value !== "object" || seen.has(value)) return [];
	seen.add(value);
	const out: object[] = [value];
	for (const child of Object.values(value)) out.push(...reachable(child, seen));
	return out;
}

const VOCABULARIES: readonly (readonly [string, unknown])[] = [
	["APPROVAL_STATES", APPROVAL_STATES],
	["APPROVAL_KINDS", APPROVAL_KINDS],
	["APPROVAL_ACTORS", APPROVAL_ACTORS],
	["OWNER_ACTIONS", OWNER_ACTIONS],
	["SWITCHABLE_FUNCTION_KEYS", SWITCHABLE_FUNCTION_KEYS],
	["CAMPAIGN_SWITCH_FUNCTIONS", CAMPAIGN_SWITCH_FUNCTIONS],
	["LOST_REASONS", LOST_REASONS],
	["QUOTE_CHANNELS", QUOTE_CHANNELS],
	["PROTECTED_SWITCH_FUNCTIONS", PROTECTED_SWITCH_FUNCTIONS],
	["JOB_STATUSES", JOB_STATUSES],
];

describe("every exported vocabulary is frozen, deeply", () => {
	for (const [name, vocabulary] of VOCABULARIES) {
		it(`${name}: every array and object in it is frozen`, () => {
			const parts = reachable(vocabulary);
			expect(parts.length).toBeGreaterThan(0);
			for (const part of parts) expect(Object.isFrozen(part), name).toBe(true);
		});

		it(`${name}: a write attempt throws and changes nothing`, () => {
			const before = JSON.stringify(vocabulary);
			for (const part of reachable(vocabulary)) {
				const target = part as Record<string, unknown> & unknown[];
				if (Array.isArray(part)) {
					expect(() => target.push("approve_everything"), name).toThrow(
						TypeError,
					);
					expect(() => {
						target[0] = "approve_everything";
					}, name).toThrow(TypeError);
					expect(() => target.splice(0, 1), name).toThrow(TypeError);
				} else {
					const key = Object.keys(part)[0] ?? "status";
					expect(() => {
						target[key] = "approve_everything";
					}, name).toThrow(TypeError);
					expect(() => {
						target.injected = true;
					}, name).toThrow(TypeError);
				}
			}
			expect(JSON.stringify(vocabulary)).toBe(before);
		});
	}
});
