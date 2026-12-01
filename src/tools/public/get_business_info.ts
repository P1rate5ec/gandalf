import { z } from "zod";
import { getBusinessInfo } from "../../config/business.js";
import { formatMoneyForSpeech } from "../../domain/pricing/index.js";
import { billableItemsOf } from "../../domain/safety/index.js";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";

const args = z.strictObject({
	topic: z
		.string()
		.regex(/^[a-z][a-z0-9_]{0,63}$/, "use a lower_snake_case topic id")
		.describe(
			"Topic id, for example hours, service_area, services, warranty, payment_methods.",
		),
});

/** "Delivery fee" -> "The delivery fee"; a label in capitals ("HST") keeps them. */
function feeName(label: string): string {
	const second = label.charAt(1);
	const first =
		second !== "" && second === second.toLowerCase()
			? label.charAt(0).toLowerCase()
			: label.charAt(0);
	return `The ${first}${label.slice(1)}`;
}

export const getBusinessInfoTool = defineTool({
	name: "get_business_info",
	scope: "public",
	description: describe(
		"Look up an approved fact about the business (hours, service area, services, policies).",
		"Use it before answering any question about the business. Status unknown means nobody has approved an answer: say you don't have that information and offer that someone will follow up. Never guess.",
	),
	args,
	tier: 0,
	async execute(ctx, input) {
		const info = getBusinessInfo(ctx.deps.config, input.topic);
		if (info.status === "unknown") {
			return {
				status: "unknown",
				code: "not_configured",
				// C9: the model's own topic is not echoed back.
				data: { known_topics: Object.keys(ctx.deps.config.topics) },
			};
		}
		// td-fix r4: the file's billable items come first, so a granted free never covers them.
		ctx.ledger.addBillableItems(billableItemsOf(ctx.deps.config));
		// td-fix F-1: the business's own fact may be repeated ("estimates are free").
		ctx.ledger.allowTermsOfConfiguredFact(info.answer);
		// td-fix F-3: a configured fee with the topic's id is part of its answer (delivery).
		const fee = ctx.deps.config.pricing.fees.find((f) => f.id === input.topic);
		if (fee === undefined)
			return {
				status: "ok",
				data: { answer: info.answer },
				speak: info.answer,
			};
		const said = `${feeName(fee.label)} is ${formatMoneyForSpeech(fee.amount_cents, fee.currency)} per ${fee.applies_to}.`;
		return {
			status: "ok",
			data: {
				answer: info.answer,
				fee: {
					label: fee.label,
					amount_cents: fee.amount_cents,
					currency: fee.currency,
					applies_to: fee.applies_to,
				},
			},
			speak: `${info.answer} ${said}`,
		};
	},
});
