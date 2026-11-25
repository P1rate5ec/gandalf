import { describe, expect, it } from "vitest";
import {
	isSwitchOn,
	owningFunctions,
	triggerRuns,
} from "../../../../src/domain/automations/engine/switches.js";
import { AUTOMATION_FUNCTIONS } from "../../../../src/domain/automations/index.js";
import { distinctTriggers, fn } from "./fixtures.js";

/*
 * switches.ts (spec E-01 and "Triggers and switches in a shared build"):
 *   owningFunctions(trigger_id: unknown): readonly number[]   sorted ascending; [] if unknown
 *   isSwitchOn(switches: unknown, key: unknown): boolean      only an own property === true
 *   triggerRuns(trigger_id: unknown, switches: unknown): {
 *     runs: boolean; function_number: number | null; switch_key: string | null;
 *     safety_path: string | null }
 * A trigger runs when the switch of any function that lists it is on; the switch named is
 * that of the LOWEST-numbered owning function whose switch is on. The emergency screen
 * (the registry's only `runs_without_switch`) runs with no switch and names its safety
 * path (the registry's reason). Everything else, and anything unreadable, is off.
 */

const OFF = {
	runs: false,
	function_number: null,
	switch_key: null,
	safety_path: null,
};

describe("switches: E-01 off until switched on", () => {
	it("E-01: every trigger of the 30 is off with no switches at all, except the emergency screen", () => {
		for (const [id, { trigger }] of distinctTriggers()) {
			const result = triggerRuns(id, {});
			if (trigger.runs_without_switch !== undefined) continue;
			expect(result, id).toEqual(OFF);
		}
	});

	it("E-01: the emergency screen runs without a switch and names its safety path", () => {
		const screen = fn(10).triggers.find((t) => t.id === "emergency_screen");
		expect(screen?.runs_without_switch).toBeDefined();
		expect(triggerRuns("emergency_screen", {})).toEqual({
			runs: true,
			function_number: 10,
			switch_key: null,
			safety_path: screen?.runs_without_switch?.reason,
		});
		expect(triggerRuns("emergency_screen", null).runs).toBe(true);
	});

	it("E-01: the owner alert of 10 is NOT a safety path: it needs 10's switch", () => {
		expect(triggerRuns("owner_alert", {})).toEqual(OFF);
		expect(triggerRuns("owner_alert", { [fn(10).switch.key]: true })).toEqual({
			runs: true,
			function_number: 10,
			switch_key: fn(10).switch.key,
			safety_path: null,
		});
	});

	it("E-01: a switch is on only when its own value is exactly true (unset or unreadable means off)", () => {
		const key = fn(1).switch.key;
		for (const value of [
			false,
			"true",
			1,
			"on",
			"yes",
			{},
			[],
			null,
			undefined,
		]) {
			expect(isSwitchOn({ [key]: value }, key), String(value)).toBe(false);
			expect(triggerRuns("missed_call", { [key]: value }).runs).toBe(false);
		}
		expect(isSwitchOn({ [key]: true }, key)).toBe(true);
	});

	it("E-01: an inherited switch value is off (prototype pollution cannot switch anything on)", () => {
		const key = fn(1).switch.key;
		const inherited = Object.create({ [key]: true }) as object;
		expect(isSwitchOn(inherited, key)).toBe(false);
		expect(triggerRuns("missed_call", inherited)).toEqual(OFF);
		const polluted = JSON.parse(`{"__proto__": {"${key}": true}}`) as object;
		expect(isSwitchOn(polluted, key)).toBe(false);
		expect(triggerRuns("missed_call", polluted)).toEqual(OFF);
	});

	it("E-01: switches that are not a plain object are all off, and nothing throws", () => {
		const key = fn(1).switch.key;
		const throwing = {};
		Object.defineProperty(throwing, key, {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		for (const switches of [
			null,
			undefined,
			"on",
			42,
			true,
			[key],
			new Map([[key, true]]),
			throwing,
		]) {
			expect(() => triggerRuns("missed_call", switches)).not.toThrow();
			expect(triggerRuns("missed_call", switches)).toEqual(OFF);
			expect(isSwitchOn(switches, key)).toBe(false);
		}
	});

	it("E-01: a null-prototype object of switches is read like a plain one", () => {
		const key = fn(1).switch.key;
		const bare = Object.create(null) as Record<string, unknown>;
		bare[key] = true;
		expect(isSwitchOn(bare, key)).toBe(true);
		expect(triggerRuns("missed_call", bare).runs).toBe(true);
	});

	it("E-01: prototype-named and unknown trigger ids and switch keys are off", () => {
		for (const id of [
			"__proto__",
			"constructor",
			"toString",
			"hasOwnProperty",
			"",
			"MISSED_CALL",
			" missed_call",
		]) {
			expect(triggerRuns(id, { [id]: true, constructor: true }), id).toEqual(
				OFF,
			);
			expect(owningFunctions(id), id).toEqual([]);
		}
		for (const id of [null, undefined, 1, {}, ["missed_call"]])
			expect(triggerRuns(id, {})).toEqual(OFF);
		expect(isSwitchOn({ __proto__: true }, "__proto__")).toBe(false);
		expect(isSwitchOn({ constructor: true }, "toString")).toBe(false);
		expect(isSwitchOn({}, "constructor")).toBe(false);
		expect(isSwitchOn({ a: true }, 1)).toBe(false);
	});

	it("E-01: the extra item's trigger (invoice reminders, outside the 30) runs on its own switch only, under no number", () => {
		expect(owningFunctions("invoice_due")).toEqual([]);
		expect(triggerRuns("invoice_due", {})).toEqual(OFF);
		const every = Object.fromEntries(
			AUTOMATION_FUNCTIONS.map((f) => [f.switch.key, true]),
		);
		expect(triggerRuns("invoice_due", every)).toEqual(OFF);
		expect(
			triggerRuns("invoice_due", {
				"automations.x_invoice_reminders.enabled": true,
			}),
		).toEqual({
			runs: true,
			function_number: null,
			switch_key: "automations.x_invoice_reminders.enabled",
			safety_path: null,
		});
	});
});

describe("switches: shared triggers (ruling 2026-11-16)", () => {
	it("lists each trigger's owning functions from the registry, sorted", () => {
		for (const [id, { owners }] of distinctTriggers())
			expect(owningFunctions(id), id).toEqual(owners.map((f) => f.number));
		expect(owningFunctions("missed_call")).toEqual([1, 26]);
		expect(owningFunctions("no_show_rebook")).toEqual([2, 24]);
		expect(owningFunctions("review_after_completion")).toEqual([3, 9, 20, 28]);
		expect(owningFunctions("pre_season")).toEqual([7, 29]);
	});

	it("runs a shared trigger when any one of its owners' switches is on, naming that switch", () => {
		for (const [id, { owners }] of distinctTriggers()) {
			if (owners.length < 2) continue;
			for (const owner of owners) {
				expect(
					triggerRuns(id, { [owner.switch.key]: true }),
					`${id} by ${owner.number}`,
				).toEqual({
					runs: true,
					function_number: owner.number,
					switch_key: owner.switch.key,
					safety_path: null,
				});
			}
		}
	});

	it("names the lowest-numbered owner when several owners' switches are on", () => {
		const all = Object.fromEntries(
			AUTOMATION_FUNCTIONS.map((f) => [f.switch.key, true]),
		);
		for (const [id, { owners, trigger }] of distinctTriggers()) {
			if (trigger.runs_without_switch !== undefined) continue;
			const lowest = owners[0];
			expect(triggerRuns(id, all).switch_key, id).toBe(lowest?.switch.key);
			expect(triggerRuns(id, all).function_number, id).toBe(lowest?.number);
		}
		expect(
			triggerRuns("review_after_completion", {
				[fn(28).switch.key]: true,
				[fn(9).switch.key]: true,
			}).function_number,
		).toBe(9);
	});

	it("switching on one function never runs a trigger it does not own (13 does not send 2's visit reminders; 12 does not send 8's or 27's)", () => {
		for (const f of AUTOMATION_FUNCTIONS) {
			const only = { [f.switch.key]: true };
			for (const [id, { owners, trigger }] of distinctTriggers()) {
				if (trigger.runs_without_switch !== undefined) continue;
				const ownsIt = owners.some((o) => o.number === f.number);
				expect(triggerRuns(id, only).runs, `${f.number} -> ${id}`).toBe(ownsIt);
			}
		}
		expect(
			triggerRuns("reminder_before_visit", { [fn(13).switch.key]: true }).runs,
		).toBe(false);
		for (const id of ["estimate_day_2_5_10", "product_quote_day_2_5_10"])
			expect(triggerRuns(id, { [fn(12).switch.key]: true }).runs).toBe(false);
	});

	it("reads frozen switches without mutating them, the same way every time", () => {
		const switches = Object.freeze({ [fn(3).switch.key]: true });
		const a = triggerRuns("review_after_completion", switches);
		const b = triggerRuns("review_after_completion", switches);
		expect(a).toEqual(b);
		expect(Object.keys(switches)).toEqual([fn(3).switch.key]);
	});
});
