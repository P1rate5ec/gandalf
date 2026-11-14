// Wave 2 task 13, coordinator's additions E and J.1 (probe C), end to end through the
// simulator's runner on the real session and database (see nothing_left_hanging.test.ts).
// Personal values are synthetic.
import { describe, expect, test } from "vitest";
import {
	NOT_SAVED_TITLE,
	PARTIAL_BODY,
	REVIEW_TITLE,
	run,
	SCHEDULING,
} from "./nothing_left_hanging_support.js";

describe("E: details the read-back never reached end with an owner task", () => {
	const refused = {
		name: "save_caller_details",
		args: {
			full_name: "Ana Testfake",
			phone: "416 555 0101",
			email: "not an email",
		},
	};
	const E_TASK = {
		kind: "follow_up",
		title: NOT_SAVED_TITLE,
		call_id: "$not_null",
	};
	const NO_CALLER_DATA = ["Ana", "Testfake", "0101", "not an email"].map(
		(v) => ({ body: `$contains:${v}` }),
	);

	test.each([
		{ how: "with no other record", first: [refused] },
		{
			how: "with a lead",
			first: [
				{
					name: "create_lead",
					args: { kind: "construction", job_type: "fence repair" },
				},
				refused,
			],
		},
	])(
		"a refused save_caller_details and a hangup ($how): one task, no values stored",
		async ({ first }) => {
			const r = await run("e_refused_details", {
				setup: { business: { locale: { default_country: "CA" } } },
				script: [
					{ caller: "I'm Ana Testfake, 416 555 0101, email not an email." },
					{ hangup: true },
				],
				model: [{ tools: first }, { say: "Could you spell your email?" }],
				expect: {
					llm_calls: 2,
					records: {
						pending_actions: { count: 0 },
						contacts: { count: 0 },
						tasks: { match: [E_TASK], none: NO_CALLER_DATA },
						audit_events: {
							match: [
								{
									action: "tool_executed",
									data: '$contains:"status":"needs_correction"',
								},
							],
						},
					},
				},
			});
			expect(r.failures.join("\n"), r.said).toBe("");
		},
	);

	test("a refused save followed by a details proposal raises no E task (the settle covers it)", async () => {
		const r = await run("e_refused_then_proposed", {
			setup: { business: { locale: { default_country: "CA" } } },
			script: [
				{ caller: "I'm Ana Testfake, 416 555 0101, email not an email." },
				{ hangup: true },
			],
			model: [
				{ tools: [refused] },
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Ana Testfake", phone: "416 555 0101" },
						},
					],
				},
			],
			expect: {
				llm_calls: 2,
				records: {
					contacts: { count: 1, match: [{ name_verified_at: "$null" }] },
					tasks: {
						match: [{ kind: "review_unverified", title: REVIEW_TITLE }],
						none: [{ title: NOT_SAVED_TITLE }],
					},
				},
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});
});

describe("J.1 (probe C): a correction after confirmed details is never lost", () => {
	/** Details confirmed, a lead exists, then a new number is proposed and heard. */
	const confirmedThenCorrection = (tail: object[], extraModel: object[]) => ({
		setup: { business: { locale: { default_country: "CA" } } },
		script: [
			{ caller: "I'm Ana Testfake, 416 555 0101, I need a fence repaired." },
			{ caller: "Yes, correct." },
			{ caller: "Actually, my number is 416 555 0177." },
			...tail,
		],
		model: [
			{
				tools: [
					{
						name: "create_lead",
						args: { kind: "construction", job_type: "fence repair" },
					},
					{
						name: "save_caller_details",
						args: { full_name: "Ana Testfake", phone: "416 555 0101" },
					},
				],
			},
			{ say: "Thanks." },
			{
				tools: [
					{
						name: "save_caller_details",
						args: { full_name: "Ana Testfake", phone: "416 555 0177" },
					},
				],
			},
			...extraModel,
		],
	});
	const truthfulReview = {
		pending_actions: {
			match: [
				{ status: "confirmed", payload: "$contains:+14165550101" },
				{ payload: "$contains:+14165550177", status: "$not_null" },
			],
		},
		contacts: {
			count: 1,
			match: [{ phone_e164: "+14165550101", phone_verified_at: "$not_null" }],
		},
		leads: { count: 1 },
		tasks: {
			match: [
				{ kind: "review_unverified", title: REVIEW_TITLE, body: PARTIAL_BODY },
			],
			none: [{ body: "$contains:0177" }, { body: "$contains:Testfake" }],
		},
	};

	test.each([
		{
			how: "its read-back lapses",
			tail: [{ advance_seconds: 200 }, { caller: "Hello?" }, { hangup: true }],
			extra: [{ say: "Sorry about that." }],
			status: "expired",
		},
		{
			how: "the caller hangs up",
			tail: [{ hangup: true }],
			extra: [],
			status: "expired",
		},
		{
			how: "another tool's proposal supersedes it",
			tail: [
				{ caller: "Hmm, and can you hold five demo boards?" },
				{ hangup: true },
			],
			extra: [
				{
					tools: [
						{
							name: "request_product_hold",
							args: { sku: "DEMO-BOARD", quantity: 5 },
						},
					],
				},
			],
			status: "superseded",
		},
	])(
		"when $how, the review task exists with a truthful body and the payload keeps the new number",
		async ({ tail, extra, status }) => {
			const raw = confirmedThenCorrection(tail, extra);
			const r = await run("j1_probe_c", {
				...raw,
				setup: {
					...raw.setup,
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
				reply_judge: status === "superseded" ? ["unclear"] : [],
				expect: {
					records: {
						...truthfulReview,
						pending_actions: {
							match: [
								...truthfulReview.pending_actions.match.slice(0, 1),
								{ payload: "$contains:+14165550177", status },
							],
						},
					},
				},
			});
			expect(r.failures.join("\n"), r.said).toBe("");
		},
	);

	// Ruling N: the reviewer's exact case. No lead; the only other record is the model-call cap's
	// callback task. The correction lapses, and the lapse turn reaches the cap.
	test("when the correction lapses on a call whose only other record is the cap's callback task, the review task still exists", async () => {
		const r = await run("j1_probe_c_cap", {
			setup: {
				business: {
					locale: { default_country: "CA" },
					limits: { max_model_calls_per_call: 3 },
				},
			},
			script: [
				{ caller: "I'm Ana Testfake, 416 555 0101." },
				{ caller: "Yes, correct." },
				{ caller: "Actually, my number is 416 555 0177." },
				{ advance_seconds: 200 },
				{ caller: "Hello?" },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Ana Testfake", phone: "416 555 0101" },
						},
					],
				},
				{ say: "Thanks." },
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Ana Testfake", phone: "416 555 0177" },
						},
					],
				},
			],
			expect: {
				end_reason: "limit_reached",
				llm_calls: 3,
				audit_includes: ["action_lapsed", "limit_reached"],
				records: {
					leads: { count: 0 },
					appointments: { count: 0 },
					pending_actions: {
						match: [
							{ status: "confirmed", payload: "$contains:+14165550101" },
							{ status: "expired", payload: "$contains:+14165550177" },
						],
					},
					contacts: {
						count: 1,
						match: [
							{ phone_e164: "+14165550101", phone_verified_at: "$not_null" },
						],
					},
					tasks: {
						count: 2,
						match: [
							{ kind: "callback" },
							{
								kind: "review_unverified",
								title: REVIEW_TITLE,
								body: PARTIAL_BODY,
							},
						],
						none: [{ body: "$contains:0177" }, { body: "$contains:Testfake" }],
					},
				},
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});

	// Ruling U.4: J.1's appointment variant. No lead; the call's other record is an appointment
	// booked after the details were confirmed. The correction then lapses and the caller hangs up.
	test("when the correction lapses on a call whose other record is an appointment, the review task still exists", async () => {
		const r = await run("j1_probe_c_appointment", {
			setup: { business: SCHEDULING, now: "2030-01-07T15:00:00Z" },
			script: [
				{
					caller: "I'd like a porch estimate. I'm Ana Testfake, 416 555 0101.",
				},
				{ caller: "Yes, correct." },
				{ caller: "Yes." },
				{ caller: "Actually, my number is 416 555 0177." },
				{ advance_seconds: 200 },
				{ caller: "Hello?" },
				{ hangup: true },
			],
			model: [
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Ana Testfake", phone: "416 555 0101" },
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
				{ say: "You're booked." },
				{
					tools: [
						{
							name: "save_caller_details",
							args: { full_name: "Ana Testfake", phone: "416 555 0177" },
						},
					],
				},
				{ say: "Sorry about that." },
			],
			expect: {
				records: {
					leads: { count: 0 },
					appointments: { count: 1 },
					pending_actions: {
						match: [
							{ status: "confirmed", payload: "$contains:+14165550101" },
							{ tool_name: "book_appointment", status: "confirmed" },
							{ status: "expired", payload: "$contains:+14165550177" },
						],
					},
					contacts: {
						count: 1,
						match: [
							{ phone_e164: "+14165550101", phone_verified_at: "$not_null" },
						],
					},
					tasks: {
						match: [
							{
								kind: "review_unverified",
								title: REVIEW_TITLE,
								body: PARTIAL_BODY,
							},
						],
						none: [
							{ body: "$contains:0177" },
							{ body: "$contains:Testfake" },
							{ body: "$contains:porch" },
						],
					},
				},
				audit_includes: ["action_lapsed", "appointment_booked"],
			},
		});
		expect(r.failures.join("\n"), r.said).toBe("");
	});
});
