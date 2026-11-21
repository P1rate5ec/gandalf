import { z } from "zod";
import { findActiveProduct, requestHold } from "../../services/catalog.js";
import { defineTool } from "../registry.js";
import {
	CONFIRM_RULE,
	confirmedContact,
	describe,
	NEEDS_CONTACT,
	proposeAction,
	shortText,
} from "./common.js";

const args = z.strictObject({
	sku: shortText(64),
	quantity: z.int().min(1).max(100_000),
});
const payload = z.strictObject({ sku: z.string(), quantity: z.int().min(1) });

export const requestProductHoldTool = defineTool({
	name: "request_product_hold",
	scope: "public",
	description: describe(
		"Ask the owner to hold items for the caller. It is a request, never a guaranteed reservation. Requires contact details confirmed on this call.",
		CONFIRM_RULE,
	),
	args,
	tier: 2,
	payload,
	async execute(ctx, input) {
		if ((await confirmedContact(ctx)) === undefined) return NEEDS_CONTACT;
		const product = await findActiveProduct(ctx.deps, input.sku);
		if (product === undefined)
			return { status: "unknown", code: "unknown_product" };
		return proposeAction(
			ctx,
			"request_product_hold",
			{ sku: product.sku, quantity: input.quantity },
			`I'll ask the owner to hold ${input.quantity} ${product.name} for you.`,
		);
	},
	async commit(ctx, confirmed) {
		const contact = await confirmedContact(ctx);
		if (contact === undefined) return NEEDS_CONTACT;
		const hold = await requestHold(ctx.deps, {
			call_id: ctx.call.call_id,
			contact_id: contact.contact_id,
			sku: confirmed.sku,
			quantity: confirmed.quantity,
		});
		if (!hold.ok)
			return hold.error.code === "unknown_product"
				? { status: "unknown", code: "unknown_product" }
				: NEEDS_CONTACT;
		return {
			status: "ok",
			code: "hold_requested",
			speak:
				"I've sent your hold request to the owner. It's a request, not a guaranteed reservation; someone will confirm with you.",
		};
	},
});
