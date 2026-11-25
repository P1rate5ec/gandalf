import { describe, expect, test } from "vitest";
import { nextAlertStep } from "../../../../src/domain/delivery/alert_steps.js";
import {
	allowed,
	type DeliveryFacts,
	judge,
} from "../../../../src/domain/delivery/judge.js";

const NONE = { opt_out: false, consent: false, quiet: false, caps: false };
const ALL = { opt_out: true, consent: true, quiet: true, caps: true };
const FINE: DeliveryFacts = {
	switch_on: true,
	channel_configured: true,
	address: "+14165550147",
	allow_list: { kind: "only", addresses: ["+14165550147"] },
	simulated: false,
	wanted: true,
	opted_out: "no",
	consent: true,
	quiet: false,
	sent_today: 0,
	sent_today_to_address: 0,
	daily_cap: 5,
	daily_cap_per_recipient: 1,
	complained: false,
	exempt: NONE,
};

test("everything holds: it goes", () => {
	expect(judge(FINE)).toEqual({ kind: "send" });
});
const CASES: [string, Partial<DeliveryFacts>, string, string][] = [
	["switch", { switch_on: false }, "hold", "switch_off"],
	["channel", { channel_configured: false }, "hold", "channel_not_configured"],
	["simulated", { simulated: true }, "block", "simulated"],
	["no address", { address: null }, "block", "no_address"],
	["nobody", { allow_list: { kind: "nobody" } }, "hold", "not_allowed"],
	["not listed", { address: "+14165550148" }, "hold", "not_allowed"],
	["source refuses", { wanted: { block: "changed" } }, "block", "changed"],
	["source waits", { wanted: { hold: "later" } }, "hold", "later"],
	["opt-out", { opted_out: "yes" }, "block", "opted_out"],
	[
		"perhaps an opt-out",
		{ opted_out: "uncertain" },
		"hold",
		"opt_out_uncertain",
	],
	["complaint", { complained: true }, "block", "complained"],
	["no consent", { consent: false }, "hold", "no_consent"],
	["quiet", { quiet: true }, "hold", "quiet_hours"],
	["quiet unknown", { quiet: null }, "hold", "quiet_hours_unset"],
	["cap", { sent_today: 5 }, "hold", "daily_cap"],
	["cap not a number", { sent_today: Number.NaN }, "hold", "daily_cap"],
	["cap zero", { daily_cap: 0 }, "hold", "daily_cap"],
	["own cap", { sent_today_to_address: 1 }, "hold", "daily_cap_per_recipient"],
];
test.each(CASES)("%s", (_name, over, kind, reason) => {
	expect(judge({ ...FINE, ...over })).toEqual({ kind, reason });
});
test("nothing exempts from the switch, the allow-list, the source or a simulation", () => {
	for (const [name, over, kind, reason] of CASES) {
		const got = judge({ ...FINE, ...over, exempt: ALL });
		if (
			[
				"switch",
				"channel",
				"simulated",
				"no address",
				"nobody",
				"not listed",
				"source refuses",
				"source waits",
				"complaint",
			].includes(name)
		)
			expect(got).toEqual({ kind, reason });
		else expect(got).toEqual({ kind: "send" });
	}
});
test("the allow-list compares whole addresses, whatever their case", () => {
	const list = { kind: "only", addresses: ["ann@example.test"] } as const;
	expect(allowed(list, "Ann@Example.test")).toBe(true);
	expect(allowed(list, "xann@example.test")).toBe(false);
	expect(
		allowed({ kind: "only", addresses: ["+1416555"] }, "+14165550147"),
	).toBe(false);
});

describe("chasing an emergency", () => {
	const base = {
		now: 1000,
		has_second: true,
		chase_ms: 100,
		max_per_person: 2,
	};
	const step = (person: number, time: number, at: number, over = {}) => ({
		person,
		time,
		at,
		dead: false,
		waiting: false,
		...over,
	});
	test.each([
		["nobody told yet", [], { person: 1, time: 1 }],
		["told just now", [step(1, 1, 950)], undefined],
		["told a while ago", [step(1, 1, 900)], { person: 1, time: 2 }],
		[
			"told enough: the second person",
			[step(1, 1, 700), step(1, 2, 800)],
			{ person: 2, time: 1 },
		],
		["not before its time", [step(1, 1, 800), step(1, 2, 950)], undefined],
		[
			"the first cannot be reached: the second at once",
			[step(1, 1, 999, { dead: true })],
			{ person: 2, time: 1 },
		],
		[
			"still waiting to be sent: the second person after the wait",
			[step(1, 1, 800, { waiting: true })],
			{ person: 2, time: 1 },
		],
		[
			"the second is chased too",
			[step(1, 1, 1), step(1, 2, 2), step(2, 1, 800)],
			{ person: 2, time: 2 },
		],
		[
			"everyone told enough",
			[step(1, 1, 1), step(1, 2, 2), step(2, 1, 3), step(2, 2, 4)],
			undefined,
		],
		[
			"both unreachable",
			[step(1, 1, 1, { dead: true }), step(2, 1, 2, { dead: true })],
			undefined,
		],
	])("%s", (_name, sent, expected) => {
		expect(nextAlertStep({ ...base, sent })).toEqual(expected);
	});
	test("without a second person it ends", () => {
		expect(
			nextAlertStep({
				...base,
				has_second: false,
				sent: [step(1, 1, 1), step(1, 2, 2)],
			}),
		).toBeUndefined();
	});
});
