import { z } from "zod";
import {
	type Decision,
	formatMoneyForSpeech,
	OWNER_DECIDES_REASON,
	summarizeProposedAgreement,
} from "../../domain/pricing/index.js";
import { evaluateOffer } from "../../services/negotiation.js";
import { withQuoteLine } from "../outcome_lines.js";
import { defineTool, type ToolResult } from "../registry.js";
import type { ToolContext } from "../types.js";
import { describe, shortText } from "./common.js";
import { parseMajorUnitsToCents } from "./money_input.js";

const args = z.strictObject({
	sku: shortText(64),
	quantity: z.int().min(1).max(100_000),
	offered_unit_price: z
		.union([z.string().max(32), z.number()])
		.describe(
			'The caller\'s offered price PER UNIT in major units, for example "85" or "85.50". Never convert to cents.',
		),
	claimed_conditions: z
		.array(shortText(50))
		.max(10)
		.optional()
		.describe(
			"Conditions the caller offers, for example pickup, pay_in_full, flexible_timeline.",
		),
	bundle_skus: z
		.array(shortText(64))
		.max(10)
		.optional()
		.describe("Other skus the caller would buy together with this one."),
});

/** The caller said this unit price, or a total equal to unit price x quantity (ledger, caller class). */
function callerStated(
	ctx: ToolContext,
	unit_cents: number,
	quantity: number,
): boolean {
	if (ctx.ledger.hasCallerCents(unit_cents)) return true;
	const total = unit_cents * quantity;
	return Number.isSafeInteger(total) && ctx.ledger.hasCallerCents(total);
}

function amounts(decision: Decision): { unit?: string; total?: string } {
	const currency = decision.currency;
	if (currency === null) return {};
	return {
		...(decision.unit_price_cents !== undefined
			? { unit: formatMoneyForSpeech(decision.unit_price_cents, currency) }
			: {}),
		...(decision.total_cents !== undefined
			? { total: formatMoneyForSpeech(decision.total_cents, currency) }
			: {}),
	};
}

export const evaluateOfferTool = defineTool({
	name: "evaluate_offer",
	scope: "public",
	description: describe(
		"Evaluate a price offer from the caller. Only this tool decides negotiation; never offer a discount, counter-price or deal it did not return.",
		"An accepted offer is only a proposed agreement that the owner must confirm; never say a sale is final.",
		'When the owner decides on price, nothing is agreed on this call: never name another price and never treat the caller\'s "deal" as agreed.',
	),
	args,
	tier: 4,
	async execute(ctx, input): Promise<ToolResult> {
		const cents = parseMajorUnitsToCents(input.offered_unit_price);
		if (!cents.ok) {
			return {
				status: "needs_correction",
				code: "invalid_amount",
				data: {
					fields: ["offered_unit_price"],
					guidance: "Ask for the offer as a price per unit, for example 85.50.",
				},
			};
		}
		if (!callerStated(ctx, cents.value, input.quantity)) {
			// F-7 S-1: only a figure the caller said is "the caller's offer". Refused before any
			// negotiation write, with one answer whatever the figure: it is never named and no
			// cents are returned, so it neither becomes tool-backed nor probes the target.
			return {
				status: "needs_correction",
				code: "offer_not_stated_by_caller",
				data: {
					fields: ["offered_unit_price"],
					guidance:
						"Use only the price the caller said, exactly as they said it. If they have not named a price per unit or a total, ask them what they are offering.",
				},
			};
		}
		const outcome = await evaluateOffer(ctx.deps, {
			call_id: ctx.call.call_id,
			sku: input.sku,
			quantity: input.quantity,
			offered_unit_price_cents: cents.value,
			claimed_conditions: input.claimed_conditions ?? [],
			bundle_skus: input.bundle_skus ?? [],
		});
		if (!outcome.ok) {
			if (outcome.error.code === "amount_over_limit") {
				// D-026: refused before any negotiation write; the owner has a task for the call.
				return {
					status: "refused",
					code: "amount_over_limit",
					speak:
						"That's more than I can record on this call. I've passed your offer to the owner, who will follow up with you.",
				};
			}
			return { status: "unknown", code: "unknown_product" };
		}
		const { decision, product } = outcome.value;
		if (decision.kind !== "accept" && decision.kind !== "counter")
			// F-7 S-2: nothing is agreed on this call; the guard now blocks agreement wording.
			ctx.ledger.notePriceLeftToOwner();
		// F-7 R11 (b): an accept is only a proposal the owner confirms; the guard now blocks
		// agreement and finality wording ("it's a deal", "we're all set", "done").
		if (decision.kind === "accept") ctx.ledger.noteProposalLeftToOwner();
		const spoken = amounts(decision);
		// C9: no null currency and no empty percent list; `decision` kept (R-C9). Every
		// amount is the domain decision's, unchanged.
		const base = {
			decision: decision.kind,
			// The caller's own quantity, echoed so the guard can let the accept summary
			// ("Proposed agreement: 10 ...") name it (R-11b tool-backed quantity).
			quantity: input.quantity,
			requires_owner_approval: decision.requires_owner_approval,
			...(decision.currency !== null ? { currency: decision.currency } : {}),
			...(decision.unit_price_cents !== undefined
				? { unit_price_cents: decision.unit_price_cents }
				: {}),
			...(decision.total_cents !== undefined
				? { total_cents: decision.total_cents }
				: {}),
			// Everything the server-built `speak` says (unit price, total, deposit amount and
			// percentage, delivery fee), from the domain decision; never a floor or minimum.
			allowed_amounts_cents: decision.speakable.allowed_amounts_cents,
			...(decision.speakable.allowed_percent_bps.length > 0
				? { allowed_percent_bps: decision.speakable.allowed_percent_bps }
				: {}),
			...(spoken.unit !== undefined ? { unit_price_spoken: spoken.unit } : {}),
			...(spoken.total !== undefined ? { total_spoken: spoken.total } : {}),
		};
		switch (decision.kind) {
			case "disabled":
				return {
					status: "unavailable",
					code: "negotiation_disabled",
					data: base,
					speak:
						"I'm not able to agree a different price myself, but I can pass your offer to the owner to review.",
				};
			case "stopped":
				if (decision.reasons.includes("evaluation_cap_reached")) {
					return {
						status: "refused",
						code: "negotiation_limit_reached",
						data: base,
						speak:
							"I've noted your offers and passed them to the owner, who will review them and get back to you. I can't evaluate more offers on this call.",
					};
				}
				return {
					status: "refused",
					code: "negotiation_stopped",
					data: base,
					speak:
						"I can't negotiate further on this call. A person from the team will follow up with you about the price.",
				};
			case "accept": {
				const summary = summarizeProposedAgreement(
					decision,
					product,
					input.quantity,
				);
				return {
					status: "ok",
					code: "proposed_agreement",
					data: base,
					speak: withQuoteLine(
						ctx.deps.config,
						`${summary} This is a proposal only; the owner needs to confirm it before it's final.`,
					),
				};
			}
			case "counter":
				return {
					status: "ok",
					code: "counter",
					data: base,
					// The trailing quantity is tool-backed (data.quantity), so R-11b lets it through.
					speak: withQuoteLine(
						ctx.deps.config,
						`The best I can offer is ${spoken.unit} each, which comes to ${spoken.total} for ${input.quantity}.`,
					),
				};
			case "escalate":
				if (decision.reasons.includes(OWNER_DECIDES_REASON)) {
					// D-145: no counter price. Only the caller's own offer is said, attributed
					// to them; it is not put in `data`, so the guard never treats it as a price.
					const offered =
						decision.currency === null
							? "your offer"
							: `your offer of ${formatMoneyForSpeech(cents.value, decision.currency)} each`;
					return {
						status: "ok",
						code: "owner_decides",
						data: base,
						speak: `I can't change the price myself; the owner decides on any price change. I've passed ${offered} for ${input.quantity} to the owner, who will review it and get back to you.`,
					};
				}
				return {
					status: "ok",
					code: "escalated",
					data: base,
					speak:
						"That's beyond what I can agree to myself. I've passed your offer to the owner, who will review it and get back to you.",
				};
			default:
				return {
					status: "needs_correction",
					code: "invalid_offer",
					data: base,
					speak:
						"I couldn't evaluate that offer. Could you tell me the quantity and the price per unit?",
				};
		}
	},
});
