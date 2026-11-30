import { z } from "zod";
import { getBusinessInfo } from "../../config/business.js";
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
		// td-fix F-1: the business's own fact may be repeated ("estimates are free").
		ctx.ledger.allowTermsOfConfiguredFact(info.answer);
		return {
			status: "ok",
			data: { answer: info.answer },
			speak: info.answer,
		};
	},
});
