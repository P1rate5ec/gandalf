import { z } from "zod";
import {
	buildCallerDetailsReadBack,
	normalizeAddress,
	normalizeEmail,
	normalizeName,
	normalizePhone,
	PREFERRED_CONTACT_METHODS,
} from "../../domain/contact/index.js";
import { saveConfirmedCallerDetails } from "../../services/contacts.js";
import { defineTool, type ToolContext } from "../registry.js";
import { CONFIRM_RULE, describe, proposeAction } from "./common.js";

const args = z.strictObject({
	full_name: z
		.string()
		.max(200)
		.optional()
		.describe("The caller's name as they said it."),
	phone: z
		.string()
		.max(40)
		.optional()
		.describe("A callback number exactly as the caller said it."),
	use_caller_id_as_phone: z
		.boolean()
		.optional()
		.describe(
			"True when the caller says the number they are calling from is the best callback number.",
		),
	email: z
		.string()
		.max(254)
		.optional()
		.describe("Email as said; spoken forms like 'at' and 'dot' are fine."),
	address: z
		.string()
		.max(400)
		.optional()
		.describe("Street address or job location."),
	preferred_contact_method: z.enum(PREFERRED_CONTACT_METHODS).optional(),
});

const payload = z.strictObject({
	full_name: z.string().optional(),
	phone_e164: z.string().optional(),
	phone_raw: z.string().optional(),
	email: z.string().optional(),
	address: z.string().optional(),
	preferred_contact_method: z.enum(PREFERRED_CONTACT_METHODS).optional(),
});
type Payload = z.infer<typeof payload>;

/** Digits said by the caller match the caller ID (allowing a missing country code). */
function matchesCallerId(digits: string, from: string | null): boolean {
	if (from === null || digits.length < 7) return false;
	const callerDigits = from.replace(/\D/g, "");
	return (
		callerDigits === digits ||
		(callerDigits.endsWith(digits) && callerDigits.length - digits.length <= 3)
	);
}

function normalize(
	ctx: ToolContext,
	input: z.infer<typeof args>,
): { payload: Payload; invalid: string[] } {
	const out: Payload = {};
	const invalid: string[] = [];
	if (input.full_name !== undefined) {
		const name = normalizeName(input.full_name);
		if (name.ok) out.full_name = name.value;
		else invalid.push("full_name");
	}
	if (input.use_caller_id_as_phone === true) {
		if (ctx.call.from_e164 === null || input.phone !== undefined)
			invalid.push("phone");
		else out.phone_e164 = ctx.call.from_e164;
	} else if (input.phone !== undefined) {
		const phone = normalizePhone(
			input.phone,
			ctx.deps.config.locale.default_country ?? null,
		);
		if (phone.ok) {
			out.phone_e164 = phone.value.e164;
			if (phone.value.extension !== null)
				out.phone_raw = `${phone.value.e164} ext ${phone.value.extension}`;
		} else if (
			phone.error.code === "country_unknown" &&
			phone.error.digits !== undefined
		) {
			if (
				matchesCallerId(phone.error.digits, ctx.call.from_e164) &&
				ctx.call.from_e164 !== null
			) {
				out.phone_e164 = ctx.call.from_e164;
			} else {
				out.phone_raw = phone.error.digits;
			}
		} else {
			invalid.push("phone");
		}
	}
	if (input.email !== undefined) {
		const email = normalizeEmail(input.email);
		if (email.ok) out.email = email.value;
		else invalid.push("email");
	}
	if (input.address !== undefined) {
		const address = normalizeAddress(input.address);
		if (address.ok) out.address = address.value;
		else invalid.push("address");
	}
	if (input.preferred_contact_method !== undefined)
		out.preferred_contact_method = input.preferred_contact_method;
	return { payload: out, invalid };
}

export const saveCallerDetailsTool = defineTool({
	name: "save_caller_details",
	scope: "public",
	description: describe(
		"Record the caller's own contact details (name, callback number, email, address, preferred contact method).",
		"Pass only what the caller said. Only the caller's own details: never details of another person.",
		CONFIRM_RULE,
	),
	args,
	consequential: true,
	payload,
	async execute(ctx, input) {
		const { payload: normalized, invalid } = normalize(ctx, input);
		if (invalid.length > 0) {
			return {
				status: "needs_correction",
				code: "invalid_fields",
				data: {
					fields: invalid,
					guidance: "Ask the caller to repeat these details.",
				},
			};
		}
		if (Object.keys(normalized).length === 0) {
			return {
				status: "needs_correction",
				code: "no_details",
				data: { guidance: "Pass at least one detail." },
			};
		}
		const readBack = buildCallerDetailsReadBack({
			name: normalized.full_name,
			phone: normalized.phone_e164 ?? normalized.phone_raw,
			email: normalized.email,
			address: normalized.address,
			preferred_method: normalized.preferred_contact_method,
		});
		return proposeAction(ctx, "save_caller_details", normalized, readBack);
	},
	async commit(ctx, confirmed) {
		const details = Object.fromEntries(
			Object.entries(confirmed).filter(([, v]) => v !== undefined),
		);
		const saved = await saveConfirmedCallerDetails(
			ctx.deps,
			ctx.call.call_id,
			details,
		);
		return { status: "ok", data: { saved_fields: saved.fields } };
	},
});
