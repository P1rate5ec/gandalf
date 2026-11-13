// Wave 2 task 13, coordinator's addition F, end to end (E and J.1 are in
// nothing_left_hanging_details.test.ts): each case drives the real session through the
// simulator's runner (scripted model and judge, ManualClock, sequential ids, a transport that
// reports every turn heard) and checks the end state in the real database.
// The fixtures are built here, not as YAML files, so the scenario count stays 65. Personal values
// are synthetic.
import { describe, expect, test } from "vitest";
import {
	FOLLOW_UP_TITLE,
	REVIEW_TITLE,
	run,
} from "./nothing_left_hanging_support.js";

const SCHEDULING = {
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
/** A caller whose line matches a seeded customer with one booked appointment. */
const SEEDED_CUSTOMER = {
	business: SCHEDULING,
	caller: { from_e164: "+14165550101" },
	contacts: [{ full_name: "Hal Example", phone_e164: "+14165550101" }],
	appointments: [
		{
			contact_phone_e164: "+14165550101",
			starts_at: "2030-01-08T15:00:00Z",
			minutes: 60,
			purpose: "kitchen estimate",
			resource_id: "estimator",
		},
	],
	now: "2030-01-07T15:00:00Z",
};

/** One follow-up task for `tool`, with the tool name and none of `values` in its body. */
function oneFollowUp(tool: string, values: readonly string[]) {
	return {
		count: 1,
		match: [
			{
				kind: "follow_up",
				title: FOLLOW_UP_TITLE,
				body: `$contains:${tool}`,
				call_id: "$not_null",
			},
		],
		none: values.map((v) => ({ body: `$contains:${v}` })),
	};
}

const NOTHING_COMMITTED_AT_END = {
	audit_includes: ["action_expired_at_call_end"],
};

describe("F: a request still pending at hangup is expired with one follow-up task", () => {
	test("a booking (details confirmed first)", async () => {
		const r = await run("f_booking", {
			setup: { business: SCHEDULING, now: "2030-01-07T15:00:00Z" },
			script: [
				{ caller: "I'd like a porch estimate. I'm Fay Example, 416 555 0144." },
				{ caller: "Yes, correct." },
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Fay Example", phone: "416 555 0144" },
						},
					],
				},
				{ tools: [{ name: "find_appointment_slots", args: {} }] },
				{
					tools: [
						{
							name: "book_appointment",
							args: { starts_at: "$slot:1", purpose: "porch estimate" },
						},
					],
				},
			],
			expect: {
				llm_calls: 3,
				records: {
					pending_actions: {
						match: [{ tool_name: "book_appointment", status: "expired" }],
					},
					appointments: { count: 0 },
					tasks: oneFollowUp("book_appointment", ["porch", "Fay", "0144"]),
				},
				...NOTHING_COMMITTED_AT_END,
				audit_excludes: ["appointment_booked"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});

	test("a cancellation", async () => {
		const r = await run("f_cancel", {
			setup: SEEDED_CUSTOMER,
			script: [
				{ caller: "I need to cancel my appointment." },
				{ hangup: true },
			],
			model: [
				{ tools: [{ name: "get_my_appointments", args: {} }] },
				{
					tools: [
						{
							name: "cancel_appointment",
							args: { appointment_id: "$seeded_appointment_id:1" },
						},
					],
				},
			],
			expect: {
				llm_calls: 2,
				records: {
					pending_actions: {
						count: 1,
						match: [{ tool_name: "cancel_appointment", status: "expired" }],
					},
					appointments: { count: 1, match: [{ status: "booked" }] },
					tasks: oneFollowUp("cancel_appointment", ["Hal", "kitchen", "2030"]),
				},
				...NOTHING_COMMITTED_AT_END,
				audit_excludes: ["appointment_cancelled", "action_committed"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});

	test("a reschedule", async () => {
		const r = await run("f_reschedule", {
			setup: SEEDED_CUSTOMER,
			script: [
				{ caller: "I need to move my appointment to another time." },
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{ name: "get_my_appointments", args: {} },
						{ name: "find_appointment_slots", args: {} },
					],
				},
				{
					tools: [
						{
							name: "reschedule_appointment",
							args: {
								appointment_id: "$seeded_appointment_id:1",
								new_starts_at: "$slot:1",
							},
						},
					],
				},
			],
			expect: {
				llm_calls: 2,
				records: {
					pending_actions: {
						count: 1,
						match: [{ tool_name: "reschedule_appointment", status: "expired" }],
					},
					appointments: { count: 1, match: [{ status: "booked" }] },
					tasks: oneFollowUp("reschedule_appointment", [
						"Hal",
						"kitchen",
						"2030",
					]),
				},
				...NOTHING_COMMITTED_AT_END,
				audit_excludes: ["appointment_rescheduled", "action_committed"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});

	test("a product hold (details confirmed first)", async () => {
		const r = await run("f_hold", {
			setup: {
				business: { locale: { default_country: "CA" } },
				products: [
					{
						sku: "DEMO-BOARD",
						name: "Demo Deck Board",
						list_price_cents: 4250,
						currency: "CAD",
						quantity_on_hand: 120,
					},
				],
			},
			script: [
				{ caller: "I'm Ivy Example, 416 555 0145. Hold five demo boards." },
				{ caller: "Yes, that's right." },
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Ivy Example", phone: "416 555 0145" },
						},
					],
				},
				{
					tools: [
						{
							name: "request_product_hold",
							args: { sku: "DEMO-BOARD", quantity: 5 },
						},
					],
				},
			],
			expect: {
				llm_calls: 2,
				records: {
					pending_actions: {
						match: [{ tool_name: "request_product_hold", status: "expired" }],
					},
					product_requests: { count: 0 },
					tasks: oneFollowUp("request_product_hold", ["DEMO", "Ivy", "0145"]),
				},
				...NOTHING_COMMITTED_AT_END,
				audit_excludes: ["hold_requested"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});

	test("details pending, then a cancel proposal supersedes them, then hangup: stored unverified with the review task", async () => {
		const r = await run("f_superseded_details", {
			setup: SEEDED_CUSTOMER,
			script: [
				{ caller: "My email is hal.testfake@example.invalid." },
				{ caller: "Hmm, actually I need to cancel my appointment." },
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { email: "hal.testfake@example.invalid" },
						},
					],
				},
				// The reply is judged unclear; the model looks up and proposes the cancellation.
				{ tools: [{ name: "get_my_appointments", args: {} }] },
				{
					tools: [
						{
							name: "cancel_appointment",
							args: { appointment_id: "$seeded_appointment_id:1" },
						},
					],
				},
			],
			reply_judge: ["unclear"],
			expect: {
				llm_calls: 3,
				records: {
					pending_actions: {
						count: 2,
						match: [
							{
								tool_name: "save_caller_details",
								status: "superseded",
								result: '$contains:"stored_unverified":true',
							},
							{ tool_name: "cancel_appointment", status: "expired" },
						],
					},
					contacts: {
						count: 1,
						match: [
							{
								email: "hal.testfake@example.invalid",
								email_verified_at: "$null",
								phone_verified_at: "$not_null",
							},
						],
					},
					tasks: {
						count: 2,
						match: [
							{ kind: "review_unverified", title: REVIEW_TITLE },
							{ kind: "follow_up", title: FOLLOW_UP_TITLE },
						],
						none: [
							{ body: "$contains:testfake" },
							{ body: "$contains:example.invalid" },
						],
					},
				},
				audit_includes: ["contact_details_saved_unverified"],
				audit_excludes: ["action_committed"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});
});
