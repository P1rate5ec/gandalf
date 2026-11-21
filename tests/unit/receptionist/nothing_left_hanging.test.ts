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

	// W3 3a (K-01, K-08; supersedes R-08 and T-05 for a call): a cancel or a reschedule is no
	// longer proposed, so nothing of it can be left pending at hangup. What F requires of it now:
	// the request is not lost (its owner task exists), nothing is pending or expired, no "did not
	// finish confirming" task is raised, and the appointment is untouched.
	test.each([
		[
			"a cancellation",
			"cancel_appointment",
			"Caller asked to cancel an appointment",
		],
		[
			"a reschedule",
			"reschedule_appointment",
			"Caller asked to reschedule an appointment",
		],
	] as const)(
		"%s: the owner task stands at hangup and nothing is left pending",
		async (_label, tool, title) => {
			const r = await run(`f_${tool}`, {
				setup: SEEDED_CUSTOMER,
				script: [
					{ caller: "I need to change my appointment." },
					{ hangup: true },
				],
				model: [{ tools: [{ name: tool, args: {} }] }, { say: "" }],
				expect: {
					llm_calls: 2,
					records: {
						pending_actions: { count: 0 },
						appointments: {
							count: 1,
							match: [
								{ status: "booked", starts_at: "2030-01-08T15:00:00.000Z" },
							],
						},
						tasks: {
							count: 1,
							match: [
								{
									kind: "appointment_change_notice",
									title,
									call_id: "$not_null",
								},
							],
							none: [
								{ title: FOLLOW_UP_TITLE },
								{ body: "$contains:Hal" },
								{ body: "$contains:kitchen" },
								{ body: "$contains:2030" },
							],
						},
					},
					audit_includes: ["appointment_change_requested"],
					audit_excludes: [
						"action_expired_at_call_end",
						"appointment_cancelled",
						"appointment_rescheduled",
						"action_committed",
					],
				},
			});
			expect(r.failures.join("\n"), r.said).toBe("");
		},
	);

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

	// W3 3a: the cancel request that followed the details used to be a proposal that superseded
	// them. It proposes nothing now, so the details stay pending until hangup and the end of the
	// call stores them unverified with the review task (as any details pending at hangup); the
	// cancel request is its own owner task. Nothing is committed.
	test("details pending, then a cancel request (which supersedes nothing), then hangup: stored unverified with the review task, and the owner task of the request", async () => {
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
				// The reply is judged unclear; the model passes the cancel request on.
				{ tools: [{ name: "cancel_appointment", args: {} }] },
				{ say: "" },
			],
			reply_judge: ["unclear"],
			expect: {
				llm_calls: 3,
				records: {
					pending_actions: {
						count: 1,
						match: [
							{
								tool_name: "save_caller_details",
								result: '$contains:"stored_unverified":true',
							},
						],
					},
					appointments: { count: 1, match: [{ status: "booked" }] },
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
							{
								kind: "appointment_change_notice",
								title: "Caller asked to cancel an appointment",
							},
						],
						none: [
							{ body: "$contains:testfake" },
							{ body: "$contains:example.invalid" },
						],
					},
				},
				audit_includes: [
					"contact_details_saved_unverified",
					"appointment_change_requested",
				],
				audit_excludes: ["action_committed", "appointment_cancelled"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});
});
