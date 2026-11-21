import { describe, expect, test } from "vitest";
import {
	type CoercionNote,
	ConfigError,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";

/*
 * Wave 3, task 2a. The loader lists every value it replaced by a stricter one in
 * `config.coerced`. This task coerces nothing, so the list is always empty; what is pinned here
 * is that the list exists, that it is the loader's alone (a file cannot write it), and the two
 * configurations the scheduling start-up refusal depends on.
 */

const SCHEDULING_ON = {
	locale: { timezone: "America/Toronto" },
	scheduling: {
		enabled: true,
		weekly: [{ day: 1, open: "09:00", close: "17:00" }],
	},
};

describe("W3 2a: coercion notes in the business configuration", () => {
	test("coerced is an empty list for an empty document and for the shipped file", () => {
		const none: readonly CoercionNote[] = [];
		expect(parseBusinessConfig({}).coerced).toEqual(none);
		expect(loadBusinessConfig().coerced).toEqual(none);
	});

	test("coerced is an empty list for a document that sets values, scheduling included", () => {
		expect(parseBusinessConfig(SCHEDULING_ON).coerced).toEqual([]);
	});

	test("coerced is frozen: a note added through a cast is refused and reaches no later load (T2A-5)", () => {
		const first = parseBusinessConfig({});
		expect(Object.isFrozen(first.coerced)).toBe(true);
		const note: CoercionNote = { path: "x", from: "true", to: "false" };
		expect(() => (first.coerced as CoercionNote[]).push(note)).toThrow(
			TypeError,
		);
		expect(first.coerced).toEqual([]);
		expect(parseBusinessConfig({}).coerced).toEqual([]);
		expect(loadBusinessConfig().coerced).toEqual([]);
		expect(Object.isFrozen(loadBusinessConfig().coerced)).toBe(true);
	});

	test("coerced cannot be written in the file", () => {
		for (const written of [
			[],
			[{ path: "scheduling.enabled", from: "true", to: "false" }],
			null,
		]) {
			expect(() => parseBusinessConfig({ coerced: written })).toThrow(
				ConfigError,
			);
			expect(() => parseBusinessConfig({ coerced: written })).toThrow(
				/unknown key\(s\) coerced/,
			);
		}
	});

	test("an already parsed configuration is refused, not parsed a second time (W3P-15)", () => {
		const parsed = parseBusinessConfig(SCHEDULING_ON);
		expect(() => parseBusinessConfig(parsed)).toThrow(
			/unknown key\(s\) coerced/,
		);
	});

	test("the shipped configuration does not trip the refusal", () => {
		// Invariant 2: the shipped file configures nothing, so scheduling is off.
		expect(loadBusinessConfig().scheduling.enabled).toBe(false);
	});

	test("the demo business still parses and still enables scheduling", () => {
		// The evaluation harness runs against it and is not refused (it never starts the call server).
		const demo = loadDemoBusiness();
		expect(demo.config.scheduling.enabled).toBe(true);
		expect(demo.config.coerced).toEqual([]);
	});
});
