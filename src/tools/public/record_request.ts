import { z } from "zod";
import {
	REQUEST_KINDS,
	REQUEST_URGENCIES,
	type RequestKind,
	recordCallerRequest,
} from "../../services/caller_requests.js";
import { defineTool } from "../registry.js";
import { describe, reachableContact, shortText } from "./common.js";

/**
 * The line code speaks for each kind. None promises an outcome, a time or a remedy, admits
 * fault, or says anything about a job, an order or an account.
 */
const LINES: Readonly<Record<RequestKind, string>> = {
	supplier:
		"I've passed your message to the team. I can't confirm any change to an order, a price or terms on this call.",
	subcontractor: "I've passed your message to the team.",
	job_status_question:
		"I've passed your question to the team, and someone will follow up with you.",
	defect_or_warranty:
		"I've written down what you described and passed it to the team, and someone will follow up with you.",
	complaint:
		"I've written down your complaint and passed it to the team, and someone will follow up with you.",
	delivery_change:
		"I've passed that delivery message to the team. Nothing changes until they confirm it.",
	invoice_question:
		"I've passed your question to the team, and someone will follow up with you.",
	job_applicant: "I've passed your message about work to the team.",
	goods_offered:
		"I've passed that to the team. I can't say on this call whether we would buy it or for how much.",
	other_message: "I've passed your message to the team.",
};

const FOLLOW_UP = ", and someone will follow up with you.";

const args = z.strictObject({
	kind: z
		.enum(REQUEST_KINDS)
		.describe(
			"supplier: a supplier about an order, backorder, price, quote or delivery. subcontractor: a trade or site person about a job, access, delays or a problem on site. job_status_question: a customer asking when the crew comes or how their job is going. defect_or_warranty: something wrong with finished work or a product. complaint: an unhappy customer or neighbour. delivery_change: moving or changing a delivery or pickup. invoice_question: an invoice, receipt, statement or amount owed. job_applicant: someone looking for work. goods_offered: someone who wants to sell us goods or materials they have. other_message: an inspector, architect, utility, insurer, neighbour, the reason a customer gave for cancelling, or anything else for the team.",
		),
	urgency: z
		.enum(REQUEST_URGENCIES)
		.describe(
			"danger: anyone could be hurt or property is being damaged now. soon: the team must see it the same day. Otherwise normal.",
		),
	reference: shortText(160).describe(
		"The company, job address, order, PO or invoice number the caller gave, in their words; write none if they gave none.",
	),
	summary: shortText(500).describe(
		"What the caller said, briefly and in their words: what, where and when. Never add a fact.",
	),
});

export const recordRequestTool = defineTool({
	name: "record_request",
	scope: "public",
	description: describe(
		"Take down a message for the team from a supplier, subcontractor, existing customer, applicant or anyone else. You cannot resolve it, look anything up for it, agree to anything, admit fault or promise an outcome. Use it instead of request_callback when one of the kinds fits.",
	),
	args,
	tier: 1,
	async execute(ctx, input) {
		const recorded = await recordCallerRequest(ctx.deps, {
			call_id: ctx.call.call_id,
			...input,
		});
		const known = (await reachableContact(ctx)) !== undefined;
		// L-20: no follow-up is promised to a caller nobody can reach yet.
		const line =
			known || ctx.call.from_e164 !== null
				? LINES[input.kind]
				: LINES[input.kind].replace(FOLLOW_UP, ".");
		return {
			status: "ok",
			code: recorded.urgent ? "request_recorded_urgent" : "request_recorded",
			// C9: guidance only when there is something to do; the description already says
			// nothing may be promised.
			data: known
				? { contact_confirmed: true }
				: {
						contact_confirmed: false,
						guidance:
							"No confirmed way to reach the caller: offer to take their name and number with save_caller_details.",
					},
			speak: recorded.urgent
				? `${ctx.deps.config.emergency.script_text} ${line}`
				: line,
			...(recorded.urgent
				? { effects: [{ type: "mark_urgent" as const }] }
				: {}),
		};
	},
});
