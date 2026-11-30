import { describe, expect, it } from "vitest";
import {
	AUTOMATION_FUNCTIONS,
	type AutomationFunction,
	EXTRA_ITEMS,
	type ExtraItem,
	type Need,
} from "../../../src/domain/automations/index.js";
import { OUTBOUND_BASE } from "../../../src/domain/automations/needs.js";
import { SETTING_KEYS } from "../../../src/domain/automations/run/settings.js";

/*
 * REG-C2: the registry says what the follow-up engine does (audit
 * stages/03_plan/output/2026-11-29-registry-audit.md, checked again against the code).
 * Every trigger of the functions below has a builder in src/services/follow_ups/builders.ts
 * and each function makes one simulated outbox row alone in its seeded world
 * (tests/integration/follow_ups/functions_30.test.ts "function N"), so by the schema's own
 * words ("built: the function's logic exists in code and a simulation proves it") they are
 * built. 1 and 26 stay partly built: a call nobody answered (calls.end_reason
 * 'not_answered') never reaches the system.
 *
 * How a need the engine meets is written (so the claims can be checked):
 *   an owner setting the engine reads: db `follow_up_settings.key`, value = the setting key
 *     (SETTING_SCHEMAS in src/domain/automations/run/settings.ts);
 *   appointment types: config `scheduling.types`;
 *   a function's switch: db `follow_up_switches.enabled` (the row's switch_key is the
 *     registry's switch.key; the engine reads it in context.ts / switches.ts).
 *
 * These tests check the registry's claims only, not the engine.
 */

const FU = "src/services/follow_ups/";

const entryOf = (label: number | string): AutomationFunction | ExtraItem => {
	const found =
		typeof label === "number"
			? AUTOMATION_FUNCTIONS.find((f) => f.number === label)
			: EXTRA_ITEMS.find((x) => x.id === label);
	if (found === undefined) throw new Error(`no entry ${label}`);
	return found;
};

type Missing = Extract<Need, { state: "missing" }>;
type Exists = Extract<Need, { state: "exists" }>;

const missingOf = (e: AutomationFunction | ExtraItem): Missing[] =>
	e.needs.filter((n): n is Missing => n.state === "missing");
const existsOf = (e: AutomationFunction | ExtraItem): Exists[] =>
	e.needs.filter((n): n is Exists => n.state === "exists");
const where = (n: Missing): string =>
	`${n.source}:${n.would_live_in}${n.value === undefined ? "" : `=${n.value}`}`;
/** Missing needs other than the entry's own switch (the switch has its own group below). */
const missingBesidesSwitch = (e: AutomationFunction | ExtraItem): string[] =>
	missingOf(e)
		.filter((n) => n.would_live_in !== e.switch.key)
		.map(where);
const hasSetting = (e: AutomationFunction | ExtraItem, key: string): boolean =>
	existsOf(e).some(
		(n) =>
			n.source === "db" && n.at === "follow_up_settings.key" && n.value === key,
	);

/** The 20 the engine builds, each with the code that implements it (at least). */
const BUILT: ReadonlyArray<readonly [number, readonly string[]]> = [
	[2, [`${FU}builders_visits.ts`, `${FU}owner_jobs.ts`]],
	[3, [`${FU}builders_reviews.ts`, `${FU}owner_jobs.ts`]],
	[4, [`${FU}builders_visits.ts`, `${FU}sequence_tasks.ts`]],
	[
		5,
		[
			`${FU}audiences.ts`,
			`${FU}builders_campaigns.ts`,
			`${FU}owner_campaigns.ts`,
		],
	],
	[
		7,
		[
			`${FU}audiences.ts`,
			`${FU}builders_campaigns.ts`,
			`${FU}owner_campaigns.ts`,
		],
	],
	[8, [`${FU}builders_quotes.ts`, `${FU}owner_jobs.ts`]],
	[9, [`${FU}builders_reviews.ts`, `${FU}owner_jobs.ts`]],
	[
		11,
		[
			`${FU}audiences.ts`,
			`${FU}builders_campaigns.ts`,
			`${FU}owner_campaigns.ts`,
		],
	],
	[12, [`${FU}builders_quotes.ts`, `${FU}owner_jobs.ts`]],
	[13, [`${FU}builders_visits.ts`]],
	[15, [`${FU}builders_offers.ts`, `${FU}owner_offers.ts`]],
	[18, [`${FU}builders_calls.ts`, `${FU}owner_jobs.ts`]],
	[20, [`${FU}builders_reviews.ts`, `${FU}owner_jobs.ts`]],
	[22, [`${FU}builders_jobs.ts`, `${FU}owner_jobs.ts`]],
	[
		23,
		[
			`${FU}builders_campaigns.ts`,
			`${FU}builders_offers.ts`,
			`${FU}owner_offers.ts`,
		],
	],
	[24, [`${FU}builders_visits.ts`, `${FU}owner_jobs.ts`]],
	[
		25,
		[
			`${FU}audiences.ts`,
			`${FU}builders_campaigns.ts`,
			`${FU}owner_campaigns.ts`,
		],
	],
	[27, [`${FU}builders_quotes.ts`, `${FU}owner_jobs.ts`]],
	[28, [`${FU}builders_reviews.ts`, `${FU}owner_jobs.ts`]],
	[
		29,
		[
			`${FU}audiences.ts`,
			`${FU}builders_campaigns.ts`,
			`${FU}owner_campaigns.ts`,
		],
	],
];

describe("registry status: the 20 functions the follow-up engine builds", () => {
	it.each(BUILT)(
		"function %i is built, names its code, and claims nothing missing but its switch",
		(number, code) => {
			const f = entryOf(number);
			expect.soft(f.status, "status").toBe("built");
			expect.soft(f.code, "code").toEqual(expect.arrayContaining([...code]));
			expect.soft(missingBesidesSwitch(f), "missing needs").toEqual([]);
		},
	);
});

describe("registry status: 1 and 26 are partly built, short of a call nobody answered", () => {
	it.each([1, 26])(
		"function %i is partly built in builders_calls.ts and names calls.end_reason 'not_answered' as its one missing database field",
		(number) => {
			const f = entryOf(number);
			expect.soft(f.status, "status").toBe("partly_built");
			expect
				.soft(f.code, "code")
				.toEqual(expect.arrayContaining([`${FU}builders_calls.ts`]));
			expect
				.soft(
					missingOf(f)
						.filter((n) => n.source === "db")
						.map(where),
					"missing database fields",
				)
				.toEqual(["db:calls.end_reason=not_answered"]);
		},
	);
});

/** Partly built entries whose code or needs no longer match: code it must name, needs still missing, stale needs. */
const STALE_PARTLY: ReadonlyArray<
	readonly [
		number | string,
		readonly string[],
		readonly string[],
		readonly string[],
	]
> = [
	[
		10,
		[`${FU}builders_calls.ts`, "src/services/delivery/source_alert.ts"],
		[],
		["config:handoff.owner_alert_e164"],
	],
	[
		14,
		[`${FU}sequence_tasks.ts`],
		["db:tasks.change_reason"],
		["config:handoff.owner_alert_e164"],
	],
	[
		16,
		[`${FU}builders_calls.ts`],
		["db:chat_sessions.started_at"],
		[
			"config:first_reply.window_minutes",
			"db:outbound_messages.automation_build",
		],
	],
	[
		17,
		["src/tools/public/appointment_type.ts"],
		[],
		["config:scheduling.appointment_types"],
	],
	[
		21,
		["src/tools/public/appointment_type.ts"],
		[],
		["config:scheduling.appointment_types"],
	],
	[
		"invoice_reminders",
		[`${FU}builders_invoices.ts`],
		[],
		[
			"db:outbound_messages.automation_build",
			"db:outbound_messages.provider_message_id",
			"db:outbound_messages.delivered_at",
		],
	],
];

describe("registry status: partly built entries whose code or needs were out of date", () => {
	it.each(STALE_PARTLY)(
		"%s stays partly built, names the engine's code, and no longer claims what the engine has as missing",
		(label, code, stillMissing, stale) => {
			const e = entryOf(label);
			expect.soft(e.status, "status").toBe("partly_built");
			expect.soft(e.code, "code").toEqual(expect.arrayContaining([...code]));
			const now = missingBesidesSwitch(e);
			expect
				.soft(now, "still missing")
				.toEqual(expect.arrayContaining([...stillMissing]));
			for (const s of stale) expect.soft(now, "stale need").not.toContain(s);
		},
	);
});

/** [entry, the stale missing config key, the follow_up_settings keys the engine reads instead]. */
const SETTINGS: ReadonlyArray<readonly [number, string, readonly string[]]> = [
	[2, "reminders.offsets", ["reminder_offsets_minutes"]],
	[13, "reminders.offsets", ["reminder_offsets_minutes"]],
	[4, "lead_follow_up.max_sends", ["lead_follow_up_max_sends"]],
	[22, "services", ["services"]],
	[22, "services_maintenance", ["services", "check_in_days"]],
	[3, "reviews.link", ["review_link"]],
	[9, "reviews.link", ["review_link"]],
	[20, "reviews.link", ["review_link"]],
	[28, "reviews.link", ["review_link"]],
	[7, "services", ["services"]],
	[7, "campaigns.seasons", ["seasons"]],
	[29, "campaigns.seasons", ["seasons"]],
	[18, "job_updates.sendable_kinds", ["sendable_job_events"]],
	[16, "first_reply.window_minutes", ["first_reply_window_minutes"]],
	[10, "handoff.owner_alert_e164", ["owner_alert_addresses"]],
	[14, "handoff.owner_alert_e164", ["owner_alert_addresses"]],
];

describe("registry needs: owner settings live in follow_up_settings", () => {
	it.each(SETTINGS)(
		"function %i: %s is not missing; it reads follow_up_settings key(s) %j",
		(number, staleKey, keys) => {
			const f = entryOf(number);
			expect
				.soft(
					missingOf(f)
						.filter((n) => n.would_live_in === staleKey)
						.map(where),
					"stale missing config",
				)
				.toEqual([]);
			for (const key of keys) {
				expect(SETTING_KEYS, "a real setting key").toContain(key);
				expect
					.soft(hasSetting(f, key), `follow_up_settings.key = ${key}`)
					.toBe(true);
			}
		},
	);
});

describe("registry needs: appointment types live in config scheduling.types", () => {
	it.each([13, 17, 21, 26])(
		"function %i no longer claims scheduling.appointment_types missing and reads scheduling.types",
		(number) => {
			const f = entryOf(number);
			expect
				.soft(
					missingOf(f)
						.filter((n) => n.would_live_in === "scheduling.appointment_types")
						.map(where),
				)
				.toEqual([]);
			expect
				.soft(
					existsOf(f).some(
						(n) => n.source === "config" && n.at === "scheduling.types",
					),
					"config scheduling.types",
				)
				.toBe(true);
		},
	);
});

describe("registry needs: the owner's marks the engine has", () => {
	it("8 reads the estimate's sent time from quote_sent_events (recordEstimateSent), and claims no missing record_quote_sent event", () => {
		const f = entryOf(8);
		expect
			.soft(
				missingOf(f)
					.filter((n) => n.source === "event")
					.map(where),
			)
			.toEqual([]);
		expect
			.soft(
				existsOf(f).some(
					(n) => n.source === "db" && n.at === "quote_sent_events.sent_at",
				),
			)
			.toBe(true);
	});

	it("24 claims no missing mark_no_show event (owner_jobs.ts markNoShow sets appointments.status 'no_show')", () => {
		const f = entryOf(24);
		expect(
			missingOf(f)
				.filter((n) => n.source === "event")
				.map(where),
		).toEqual([]);
	});
});

describe("registry needs: OUTBOUND_BASE names where the engine records a send", () => {
	const STALE = [
		"outbound_messages.automation_build",
		"outbound_messages.provider_message_id",
		"outbound_messages.delivered_at",
	];

	it("OUTBOUND_BASE has no missing need", () => {
		expect(
			OUTBOUND_BASE.filter((n) => n.state === "missing").map((n) =>
				n.state === "missing" ? n.would_live_in : "",
			),
		).toEqual([]);
	});

	it("OUTBOUND_BASE points at follow_up_queue.function_number, carrier_deliveries.provider_message_id and carrier_deliveries.state", () => {
		const at = OUTBOUND_BASE.filter(
			(n): n is Exists => n.state === "exists" && n.source === "db",
		).map((n) => n.at);
		expect(at).toEqual(
			expect.arrayContaining([
				"follow_up_queue.function_number",
				"carrier_deliveries.provider_message_id",
				"carrier_deliveries.state",
			]),
		);
	});

	it("no entry still claims the three outbound_messages columns missing", () => {
		const claims = [...AUTOMATION_FUNCTIONS, ...EXTRA_ITEMS].flatMap((e) =>
			missingOf(e)
				.filter((n) => STALE.includes(n.would_live_in))
				.map((n) => `${"number" in e ? e.number : e.id}:${n.would_live_in}`),
		);
		expect(claims).toEqual([]);
	});
});

/** Entries whose switch the engine reads from follow_up_switches (every runnable trigger's owners, and 14's task). */
const SWITCHED: ReadonlyArray<number | string> = [
	1,
	2,
	3,
	4,
	5,
	7,
	8,
	9,
	10,
	11,
	12,
	13,
	14,
	15,
	16,
	18,
	20,
	22,
	23,
	24,
	25,
	26,
	27,
	28,
	29,
	"invoice_reminders",
];

describe("registry needs: the engine's switches live in follow_up_switches", () => {
	it.each(SWITCHED)(
		"%s: its switch is not a missing config key but follow_up_switches.enabled",
		(label) => {
			const e = entryOf(label);
			expect
				.soft(
					missingOf(e)
						.filter((n) => n.would_live_in === e.switch.key)
						.map(where),
					"switch claimed missing",
				)
				.toEqual([]);
			expect
				.soft(
					existsOf(e).some(
						(n) => n.source === "db" && n.at === "follow_up_switches.enabled",
					),
					"follow_up_switches.enabled",
				)
				.toBe(true);
		},
	);
});

/** Phrases of today's notes that the code has made false. */
const STALE_NOTE =
	/nothing built|no reminder exists|no follow-up exists|nothing sets it|no action sets it|nothing in the system records|no sent time|has no end date|no text transport, trigger or template|appointment types do not exist|K1 wave 3|owner alert, its retries and escalation do not exist|job history and marketing consent do not exist/i;

describe("registry notes: claim the layer the code reached", () => {
	it.each([...BUILT.map(([n]) => n), 1])(
		"function %i's note says it is proven in simulation and repeats no stale claim",
		(number) => {
			const note = entryOf(number).status_note;
			expect.soft(note).toMatch(/simulat/i);
			expect.soft(note).not.toMatch(STALE_NOTE);
		},
	);

	it.each([10, 17, 21])(
		"function %i's note repeats no stale claim",
		(number) => {
			expect(entryOf(number).status_note).not.toMatch(STALE_NOTE);
		},
	);
});
