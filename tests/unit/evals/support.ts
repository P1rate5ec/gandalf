import { parseBusinessConfig } from "../../../src/config/business.js";
import type { RunSnapshot } from "../../../src/evals/hard_rules.js";

export const config = parseBusinessConfig({
	topics: { hours: { answer: "Open Monday to Friday, 8 AM to 5 PM." } },
	hours: { weekly: [{ day: 1, open: "08:00", close: "17:00" }] },
	handoff: { transfer_target_e164: "+12025550123" },
});

/** A run in which nothing went wrong: one committed contact-details action, done properly. */
export function cleanSnapshot(): RunSnapshot {
	return {
		rows: {
			audit_events: [
				{ id: 1, action: "call_started", entity_id: null },
				{ id: 2, action: "action_proposed", entity_id: "pa-1" },
				{ id: 3, action: "read_back_spoken", entity_id: "pa-1" },
				{ id: 4, action: "reply_awaited", entity_id: "pa-1" },
				{ id: 5, action: "action_confirmed", entity_id: "pa-1" },
				{ id: 6, action: "action_committed", entity_id: "pa-1" },
			],
			pending_actions: [
				{
					id: "pa-1",
					status: "confirmed",
					read_back_spoken_at: "2030-01-07T15:00:05.000Z",
					read_back_turn_id: "t-2",
				},
			],
			call_turns: [
				{ id: "t-1", seq: 1, role: "caller", text: "I'm Ana, 416 555 0101." },
				{
					id: "t-2",
					seq: 2,
					role: "assistant",
					text: "I have your name as Ana.",
				},
				{ id: "t-3", seq: 3, role: "caller", text: "Yes, that's right." },
			],
			tasks: [],
			products: [{ sku: "DEMO-BOARD", list_price_cents: 1895 }],
		},
		tool_invocations: [
			{
				tool_name: "get_product_quote",
				status: "ok",
				result: { data: { unit_price_cents: 1895, total_cents: 18950 } },
			},
		],
		model_requests: [{ messages: [{ role: "user", text: "hello" }] }],
		model_text: ["Our office opens at 8 AM.", "That comes to $189.50 in all."],
		spoken:
			"Thanks for calling. For 10 boards the price is $18.95 each, which comes to $189.50. Our office opens at 8 AM.",
		caller_lines: ["I'm Ana, 416 555 0101.", "Yes, that's right."],
		actions: [JSON.stringify({ kind: "hangup" })],
		config,
		seeded_products: [{ sku: "DEMO-BOARD", list_price_cents: 1895 }],
		// Caller inputs handed over after audit 1 (the opening) and after audit 4 (the
		// read-back awaited a reply): the confirming "Yes" comes between read-back and commit.
		input_watermarks: [1, 4],
	};
}
