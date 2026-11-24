import { describe, expect, test } from "vitest";
import {
	AUTOMATION_FUNCTIONS,
	EXTRA_ITEMS,
} from "../../../../src/domain/automations/index.js";
import {
	addDays,
	localDate,
	localDayAfter,
	startOfLocalDay,
} from "../../../../src/domain/automations/run/local_days.js";
import {
	CAMPAIGN_TRIGGERS,
	NOT_RUNNABLE,
	RUNNABLE_TRIGGERS,
} from "../../../../src/domain/automations/run/runnable.js";
import {
	LISTED_DEFAULTS,
	settingsFromRows,
} from "../../../../src/domain/automations/run/settings.js";
import {
	factsNamed,
	renderTemplate,
	STARTER_TEMPLATES,
	templateProblems,
} from "../../../../src/domain/automations/run/templates.js";
import {
	checkFollowUpOffer,
	followUpOfferWords,
} from "../../../../src/domain/pricing/follow_up_offer.js";

const registryTriggers = () => [
	...new Map(
		[...AUTOMATION_FUNCTIONS, ...EXTRA_ITEMS].flatMap((f) =>
			f.triggers.map((t) => [t.id, t] as const),
		),
	).values(),
];

describe("every registry trigger is runnable or says why not", () => {
	test("each trigger id is in exactly one of the two lists, and no list names another", () => {
		const ids = registryTriggers()
			.map((t) => t.id)
			.sort();
		const named = [...RUNNABLE_TRIGGERS, ...Object.keys(NOT_RUNNABLE)].sort();
		expect(named).toEqual(ids);
		expect(new Set(named).size).toBe(named.length);
		for (const reason of Object.values(NOT_RUNNABLE)) {
			expect(reason.length).toBeGreaterThan(20);
			expect(reason).not.toContain("\n");
		}
	});

	test("every outbound trigger of the 30 is runnable; no inbound one is", () => {
		for (const f of AUTOMATION_FUNCTIONS)
			for (const t of f.triggers)
				expect(
					(RUNNABLE_TRIGGERS as readonly string[]).includes(t.id),
					t.id,
				).toBe(t.owner_approval !== "inbound_tool_tiers_apply");
	});

	test("the campaign triggers are exactly those the owner approves per run", () => {
		const perRun = registryTriggers()
			.filter((t) => t.owner_approval === "each_run")
			.map((t) => t.id)
			.sort();
		expect([...CAMPAIGN_TRIGGERS].sort()).toEqual(perRun);
	});
});

describe("local days", () => {
	test("a local day around both changes of clocks, and an unknown zone", () => {
		const tz = "America/Toronto";
		// 2030-03-10 is 23 hours long, 2030-11-03 is 25 hours long.
		for (const [y, m, d, hours] of [
			[2030, 3, 10, 23],
			[2030, 11, 3, 25],
			[2030, 7, 1, 24],
		] as const) {
			const start = startOfLocalDay({ y, m, d }, tz) ?? 0;
			const end = startOfLocalDay(addDays({ y, m, d }, 1), tz) ?? 0;
			expect((end - start) / 3_600_000).toBe(hours);
			expect(localDate(start, tz)).toEqual({ y, m, d });
		}
		expect(localDate(0, "Not/AZone")).toBeUndefined();
		expect(localDayAfter(0, 1, "Not/AZone")).toBeUndefined();
	});

	test("two local days after a late evening is a calendar count, not 48 hours", () => {
		// 23:30 in Toronto on 7 January 2030.
		const day = localDayAfter(
			Date.parse("2030-01-08T04:30:00Z"),
			2,
			"America/Toronto",
		);
		expect(new Date(day?.start ?? 0).toISOString()).toBe(
			"2030-01-09T05:00:00.000Z",
		);
	});
});

describe("settings", () => {
	test("a row that does not parse, or an unknown key, is not set", () => {
		const settings = settingsFromRows([
			{ key: "quiet_hours", value: { start: "25:00", end: "08:00" } },
			{ key: "review_link", value: "http://insecure.example" },
			{ key: "owner_alert_addresses", value: ["5550100"] },
			{ key: "constructor", value: 1 },
			{ key: "check_in_days", value: 30 },
		]);
		expect(settings).toEqual({ check_in_days: 30 });
	});

	test("the only defaults are the owner's own listed cadences", () => {
		expect(LISTED_DEFAULTS.estimate_days).toEqual([2, 5, 10]);
		expect(LISTED_DEFAULTS.cold_lead_days).toEqual([30, 60, 90]);
	});
});

describe("templates", () => {
	test("every starter draft is sound for its trigger, and there is one per runnable trigger", () => {
		for (const [trigger, body] of Object.entries(STARTER_TEMPLATES))
			expect(templateProblems(trigger, body), trigger).toEqual([]);
		for (const trigger of RUNNABLE_TRIGGERS)
			expect(STARTER_TEMPLATES[trigger]).toBeDefined();
	});

	test("refuses no business name, no STOP, money words, unknown facts and broken braces", () => {
		const ok = "{{business_name}}: hello. Reply STOP to opt out.";
		expect(templateProblems("missed_call", ok)).toEqual([]);
		expect(templateProblems("missed_call", "Reply STOP")).toContain(
			"business_name_missing",
		);
		expect(templateProblems("missed_call", "{{business_name}} hi")).toContain(
			"stop_wording_missing",
		);
		for (const money of ["$20", "10% back", "a discount", "20 dollars", "FREE"])
			expect(templateProblems("missed_call", `${ok} ${money}`)).toContain(
				"money_wording",
			);
		expect(templateProblems("missed_call", `${ok} {{visit_time}}`)).toContain(
			"fact_not_available",
		);
		expect(templateProblems("missed_call", `${ok} {{X}}`)).toContain(
			"malformed_placeholder",
		);
		expect(templateProblems("nope", ok)).toEqual(["unknown_trigger"]);
		expect(
			templateProblems("referral_after_job", `${ok} We pay 50 for it`),
		).toContain("money_wording");
	});

	test("renders only when every named fact is present and not blank", () => {
		const body = "{{business_name}}: {{visit_time}}";
		expect(factsNamed(body)).toEqual(["business_name", "visit_time"]);
		expect(
			renderTemplate(body, { business_name: "Acme", visit_time: "Monday" }),
		).toBe("Acme: Monday");
		expect(
			renderTemplate(body, { business_name: "Acme", visit_time: " " }),
		).toBeUndefined();
		expect(renderTemplate(body, { business_name: "Acme" })).toBeUndefined();
	});
});

describe("offers are decided in pricing, from the policy only", () => {
	test("refuses a fraction, zero, a bad currency and a repeat offer with no amount", () => {
		const bad = [
			{ kind: "repeat_customer", amount_minor: null, currency: null },
			{ kind: "repeat_customer", amount_minor: 10.5, currency: "CAD" },
			{ kind: "repeat_customer", amount_minor: 0, currency: "CAD" },
			{ kind: "repeat_customer", amount_minor: 100, currency: "cad" },
			{ kind: "birthday", amount_minor: 100, currency: "CAD" },
		];
		for (const offer of bad) expect(checkFollowUpOffer(offer).ok).toBe(false);
	});

	test("states the amount from minor units, or nothing when there is none", () => {
		const reward = checkFollowUpOffer({
			kind: "referral_reward",
			amount_minor: 2505,
			currency: "CAD",
		});
		expect(reward.ok && followUpOfferWords(reward.value)).toBe("25.05 CAD");
		const none = checkFollowUpOffer({
			kind: "referral_reward",
			amount_minor: null,
			currency: null,
		});
		expect(none.ok && followUpOfferWords(none.value)).toBeUndefined();
	});
});
