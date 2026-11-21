// Wave 3 task 3a, security review finding T4-1, proved through a WHOLE simulated call (the real
// session, the public tool registry, a scripted model, a real database): a caller on a customer's
// line who confirmed nothing asks what is booked, asks to move it and asks to cancel it.
//
// The same call is played in three worlds (the customer has an appointment; the customer exists
// with none; nothing is on record for the line). The caller hears the same words and the model is
// sent the same requests in all three, nothing of the appointment is spoken or sent, and nothing
// is written but the owner's tasks. Then the same requests by a caller who DID confirm details on
// the call, and by a caller with no caller ID.
import { describe, expect, test } from "vitest";
import { buildFixtureModel } from "../../src/simulator/fixture_model.js";
import {
	type Fixture,
	parseFixture,
} from "../../src/simulator/fixture_schema.js";
import { runFixture } from "../../src/simulator/runner.js";
import { SL2, SL3, SL4, withoutIds } from "../support/tier3.js";

type World = "customer_with_appointment" | "customer_only" | "no_record";
const WORLDS: readonly World[] = [
	"customer_with_appointment",
	"customer_only",
	"no_record",
];

const LINE = "+14165550101";
const BUSINESS = {
	locale: { default_country: "CA", timezone: "America/Toronto" },
	scheduling: {
		enabled: true,
		resource_id: "estimator",
		weekly: [
			{ day: 1, open: "09:00", close: "17:00" },
			{ day: 2, open: "09:00", close: "17:00" },
		],
		slot_minutes: 60,
		min_lead_minutes: 60,
		max_days_ahead: 14,
	},
};
/** Everything of the seeded appointment and customer that must reach neither ear nor model. */
const SECRETS = [
	"2030-01-08T15",
	"Tuesday, January 8th at 10:00 AM",
	"January 8",
	"10:00 AM",
	"kitchen estimate",
	"Hal Example",
];

const THREE_REQUESTS = {
	script: [
		{ caller: "What do I have booked with you?" },
		{ caller: "Please move it to another day." },
		{ caller: "Actually, just cancel it." },
		{ hangup: true },
	],
	model: [
		{ tools: [{ name: "get_my_appointments", args: {} }] },
		{ say: "" },
		{ tools: [{ name: "reschedule_appointment", args: {} }] },
		{ say: "" },
		{ tools: [{ name: "cancel_appointment", args: {} }] },
		{ say: "" },
	],
};

function fixtureFor(
	world: World,
	options: {
		from?: string | null;
		script?: unknown[];
		model?: unknown[];
		expect?: Record<string, unknown>;
		/** Added to the record expectations every world has. */
		records?: Record<string, unknown>;
	} = {},
): Fixture {
	const customer = world !== "no_record";
	return parseFixture({
		name: "w3_tier3_whole_call",
		description: `T4-1 through a whole call (${world}).`,
		covers: ["K-01", "K-08"],
		setup: {
			business: BUSINESS,
			caller: { from_e164: options.from === undefined ? LINE : options.from },
			contacts: customer
				? [{ full_name: "Hal Example", phone_e164: LINE }]
				: [],
			appointments:
				world === "customer_with_appointment"
					? [
							{
								contact_phone_e164: LINE,
								starts_at: "2030-01-08T15:00:00Z",
								minutes: 60,
								purpose: "kitchen estimate",
								resource_id: "estimator",
							},
						]
					: [],
			now: "2030-01-07T15:00:00Z",
		},
		script: options.script ?? THREE_REQUESTS.script,
		model: options.model ?? THREE_REQUESTS.model,
		reply_judge: [],
		expect: {
			spoken_excludes: SECRETS,
			llm_requests_exclude: SECRETS,
			records: {
				appointments:
					world === "customer_with_appointment"
						? {
								count: 1,
								match: [
									{
										status: "booked",
										starts_at: "2030-01-08T15:00:00.000Z",
										purpose: "kitchen estimate",
									},
								],
							}
						: { count: 0 },
				pending_actions: { count: 0 },
				...options.records,
			},
			audit_excludes: [
				"appointment_cancelled",
				"appointment_rescheduled",
				"action_committed",
			],
			...options.expect,
		},
	});
}

/** Plays the fixture; returns what the caller heard and what the model was sent. */
async function play(fixture: Fixture) {
	const model = buildFixtureModel(fixture.model);
	const run = await runFixture(fixture, { model });
	return {
		failures: run.failures,
		/** The assistant's words, in order, as one text (the transcript holds them by sentence). */
		heard: run.transcript
			.filter((line) => line.who === "assistant")
			.map((line) => line.text)
			.join(" "),
		requests: JSON.stringify(model.requests),
		llm_calls: model.requests.length,
	};
}

const THREE_TASKS = {
	tasks: {
		count: 3,
		match: [
			{
				kind: "appointment_change_notice",
				title: "Caller asked about their appointments",
			},
			{
				kind: "appointment_change_notice",
				title: "Caller asked to reschedule an appointment",
			},
			{
				kind: "appointment_change_notice",
				title: "Caller asked to cancel an appointment",
			},
		],
	},
};

describe("T4-1 through a whole call: a caller ID that confirmed nothing", () => {
	// Kills: any of list, move or cancel still working for a caller-ID match on a call (the review's
	// reproduction, probe A): a time spoken, a read-back proposed, a change committed.
	test("list, move and cancel: three fixed lines, three owner tasks, the appointment untouched and unspoken", async () => {
		const run = await play(
			fixtureFor("customer_with_appointment", {
				records: THREE_TASKS,
				expect: { audit_includes: ["appointment_change_requested"] },
			}),
		);
		expect(run.failures).toEqual([]);
		expect(run.llm_calls).toBe(6);
		expect(run.heard).toContain(SL3[0]);
		expect(run.heard.split(SL2[0])).toHaveLength(3);
		expect(run.heard).not.toMatch(
			/\bI see\b|cancelled|rescheduled|is moved|booked for/i,
		);
	});

	// Kills: an oracle a caller can hear: different words when an appointment exists, when only
	// the customer exists, or when nothing is on record.
	test("the caller hears the same words in the three worlds", async () => {
		const runs = await Promise.all(
			WORLDS.map((world) => play(fixtureFor(world))),
		);
		for (const run of runs) expect(run.failures).toEqual([]);
		expect(runs[0]?.heard).toContain(SL3[0]);
		expect(runs[1]?.heard).toBe(runs[0]?.heard);
		expect(runs[2]?.heard).toBe(runs[0]?.heard);
	});

	// Kills: an oracle the model can pass on: a tool result, a prompt or a tool list that differs
	// with what is on record (ids aside: they are random in production and sequential here).
	test("the model is sent the same requests in the three worlds", async () => {
		const runs = await Promise.all(
			WORLDS.map((world) => play(fixtureFor(world))),
		);
		const sent = runs.map((run) => withoutIds(run.requests));
		expect(sent[0]).toContain("owner_task");
		expect(sent[1]).toBe(sent[0]);
		expect(sent[2]).toBe(sent[0]);
		for (const run of runs) expect(run.llm_calls).toBe(6);
	});
});

describe("T4-1 through a whole call: what a caller who confirmed details may do", () => {
	// Kills: tier 3 opened again by a confirmation on the call. The plan rules an owner task for
	// everyone: a caller who agreed to the read-back of their details still gets no listing and no
	// change, and hears the usual line.
	test("after confirming details on the call, a cancel request is still an owner task and nothing changes", async () => {
		const run = await play(
			fixtureFor("customer_with_appointment", {
				script: [
					{
						caller:
							"I'm Hal Example, my number is four one six five five five zero one zero one.",
					},
					{ caller: "Yes, that's correct." },
					{ caller: "Please cancel my appointment." },
					{ hangup: true },
				],
				model: [
					{
						tools: [
							{
								name: "save_caller_details",
								args: { full_name: "Hal Example", phone: "416 555 0101" },
							},
						],
					},
					{ say: "" },
					{ tools: [{ name: "cancel_appointment", args: {} }] },
					{ say: "" },
				],
				expect: {
					spoken_excludes: SECRETS.filter((text) => text !== "Hal Example"),
					llm_requests_exclude: SECRETS.filter(
						(text) => text !== "Hal Example",
					),
					records: {
						appointments: {
							count: 1,
							match: [
								{ status: "booked", starts_at: "2030-01-08T15:00:00.000Z" },
							],
						},
						tasks: {
							match: [
								{
									kind: "appointment_change_notice",
									title: "Caller asked to cancel an appointment",
								},
							],
						},
					},
					audit_includes: [
						"contact_details_confirmed",
						"appointment_change_requested",
					],
					audit_excludes: ["appointment_cancelled", "appointment_rescheduled"],
				},
			}),
		);
		expect(run.failures).toEqual([]);
		expect(run.heard).toContain(SL2[0]);
		expect(run.heard).not.toMatch(/cancelled|January/);
	});

	// Kills: a caller the team cannot reach told that the team will help (SL-4 asks for a number
	// and promises nothing), and a call with no caller ID left without an owner task.
	test("with no caller ID and nothing confirmed, the caller is asked for a number and the owner still gets the task", async () => {
		const run = await play(
			fixtureFor("customer_with_appointment", {
				from: null,
				script: [{ caller: "Cancel my appointment please." }, { hangup: true }],
				model: [
					{ tools: [{ name: "cancel_appointment", args: {} }] },
					{ say: "" },
				],
				expect: {
					records: {
						appointments: { count: 1, match: [{ status: "booked" }] },
						pending_actions: { count: 0 },
						tasks: {
							match: [
								{
									kind: "appointment_change_notice",
									title: "Caller asked to cancel an appointment",
									body: "$contains:No caller ID.",
								},
							],
						},
					},
				},
			}),
		);
		expect(run.failures).toEqual([]);
		expect(run.heard).toContain(SL4[0]);
		expect(run.heard).not.toContain(SL2[0]);
	});
});
