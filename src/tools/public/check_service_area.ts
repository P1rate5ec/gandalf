import { z } from "zod";
import { tripFeeFor } from "../../domain/pricing/index.js";
import { checkServiceArea } from "../../domain/service_area/index.js";
import { defineTool } from "../registry.js";
import { describe } from "./common.js";

/*
 * Lane leadintake (D-187): does the business work at the caller's place? Decided by code from
 * `service_area` in config/business alone; nothing is guessed. A trip fee is stated only through
 * src/domain/pricing and only when the matching zone has one configured. The words are built here
 * and spoken by the server; the model never states the fee itself.
 */

/*
 * Two required parameters, not three optional ones: every public tool is sent strict, and the
 * provider allows at most 24 optional parameters across all strict schemas in one request
 * (tests/contract/llm/tool_budget.test.ts). The kind says which of the three the caller gave.
 */
const LENGTHS = {
	postal_code: { min: 3, max: 16 },
	town: { min: 1, max: 60 },
	address: { min: 1, max: 160 },
} as const;

const args = z
	.strictObject({
		place_kind: z
			.enum(["postal_code", "town", "address"])
			.describe(
				"What the caller gave: a postal code or ZIP, a town or city, or an address when that is all there is.",
			),
		place: z
			.string()
			.trim()
			.min(1)
			.max(160)
			.describe("The postal code, town or address as the caller said it."),
	})
	.refine(
		(v) =>
			v.place.length >= LENGTHS[v.place_kind].min &&
			v.place.length <= LENGTHS[v.place_kind].max,
		"the place is too short or too long for its kind",
	);

const FOLLOW_UP =
	"I can't confirm whether we cover that area. Someone from the team will follow up with you about it.";

export const checkServiceAreaTool = defineTool({
	name: "check_service_area",
	scope: "public",
	description: describe(
		"Check whether the business works at the caller's place, from their postal code, town or address.",
		"Use it before saying whether you cover a place. Status unknown means it cannot be confirmed: never guess; say someone will follow up. Never state a trip fee yourself: when there is one, the system says it.",
	),
	args,
	tier: 0,
	async execute(ctx, input) {
		const config = ctx.deps.config;
		const area = config.service_area;
		const found = checkServiceArea(
			{
				zones: area.zones,
				outside_when_unlisted: area.outside_when_unlisted,
			},
			{ [input.place_kind]: input.place },
		);
		if (found.status === "unknown")
			return {
				status: "unknown",
				code: found.reason,
				data: { area: "unknown" },
				speak: FOLLOW_UP,
			};
		if (found.status === "outside")
			return {
				status: "ok",
				data: { area: "outside" },
				speak:
					"That place is outside the area we serve. I can still take your details and someone from the team will get back to you.",
			};
		const fee = tripFeeFor(
			found.zone.trip_fee,
			config.pricing,
			config.locale.currency,
		);
		return {
			status: "ok",
			data: {
				area: "inside",
				zone: found.zone.label ?? found.zone.id,
				trip_fee: fee.status === "stated" ? "stated" : "not_stated",
			},
			speak:
				fee.status === "stated"
					? `Yes, that is in the area we serve. ${fee.words}`
					: "Yes, that is in the area we serve.",
		};
	},
});
