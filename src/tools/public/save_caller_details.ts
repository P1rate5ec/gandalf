import { z } from "zod";
import {
	buildCallerDetailsReadBack,
	normalizeAddress,
	normalizeEmail,
	normalizeName,
	normalizePhone,
	PREFERRED_CONTACT_METHODS,
} from "../../domain/contact/index.js";
import { recordAudit } from "../../services/audit.js";
import { getCallDetail } from "../../services/calls.js";
import { saveConfirmedCallerDetails } from "../../services/contacts.js";
import { upsertTaskForCall } from "../../services/intake.js";
import { OUTCOME } from "../outcome_lines.js";
import { defineTool, type ToolContext, type ToolResult } from "../registry.js";
import {
	CONFIRM_RULE,
	describe,
	guardReadBackFragments,
	proposeAction,
	type ReadBackField,
} from "./common.js";

const TOOL_NAME = "save_caller_details";
const LEFT_TASK_TITLE =
	"Confirm a caller detail the system could not read back";
const ASK_AGAIN = "Ask the caller to say these details again.";
const DO_NOT_ASK =
	"Do not ask for this again. Tell the caller the team will confirm it, and carry on.";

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
type Args = z.infer<typeof args>;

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
	input: Args,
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

const SURROUNDING_QUOTES: readonly (readonly [string, string])[] = [
	['"', '"'],
	["\u201c", "\u201d"],
	["'", "'"],
	["\u2018", "\u2019"],
];

/**
 * G2: tidies a name or address once. NFC and trim; one pair of surrounding quotes
 * removed; one trailing period or comma removed after a letter, mark or digit; a curly,
 * modifier or backtick apostrophe between two letters becomes a straight one. It only
 * removes characters or maps an apostrophe: an inner period is left for the shape check.
 */
function tidyFragment(value: string): string {
	let text = value.normalize("NFC").trim();
	const pair = SURROUNDING_QUOTES.find(
		([open, close]) =>
			text.length >= 2 && text.startsWith(open) && text.endsWith(close),
	);
	if (pair !== undefined) text = text.slice(1, -1).trim();
	text = text.replace(/(?<=[\p{L}\p{M}\p{N}])[.,]$/u, "");
	return text.replace(/(?<=\p{L}\p{M}*)[\u2018\u2019\u02bc`](?=\p{L})/gu, "'");
}

/** The argument that carries each guarded read-back field. The phone is code-normalised digits and is not guarded. */
const FRAGMENT_ARG: Readonly<
	Record<ReadBackField, "full_name" | "email" | "address">
> = {
	name: "full_name",
	email: "email",
	address: "address",
};
const FRAGMENT_FIELDS = Object.keys(FRAGMENT_ARG) as ReadBackField[];

/** This call's earlier guard outcomes for this tool, from its own audits (R2-W2-C10). */
async function fragmentHistory(
	ctx: ToolContext,
): Promise<{ blocked: Set<string>; left: Set<string> }> {
	const blocked = new Set<string>();
	const left = new Set<string>();
	const detail = await getCallDetail(ctx.deps, ctx.call.call_id);
	if (!detail.ok) return { blocked, left };
	for (const row of detail.value.audit_events) {
		const data = row.data as { tool_name?: unknown; fields?: unknown } | null;
		if (data?.tool_name !== TOOL_NAME || !Array.isArray(data.fields)) continue;
		const into =
			row.action === "read_back_blocked"
				? blocked
				: row.action === "read_back_field_left"
					? left
					: undefined;
		for (const field of data.fields)
			if (typeof field === "string") into?.add(field);
	}
	return { blocked, left };
}

function audit(
	ctx: ToolContext,
	action: string,
	data: Record<string, unknown>,
) {
	return recordAudit(ctx.deps.db, {
		actor_type: "receptionist",
		action,
		call_id: ctx.call.call_id,
		data,
		at: ctx.deps.clock.now(),
	});
}

/** Field names only: no caller text reaches the audit or the task (K-02). */
async function leaveForTeam(
	ctx: ToolContext,
	fields: string[],
	allLeft: readonly string[],
): Promise<void> {
	await audit(ctx, "read_back_field_left", { tool_name: TOOL_NAME, fields });
	await upsertTaskForCall(ctx.deps, ctx.call.call_id, {
		kind: "review_unverified",
		title: LEFT_TASK_TITLE,
		body: `Fields: ${allLeft.join(", ")}. Call: ${ctx.call.call_id}.`,
		match: "kind_and_title",
	});
}

/**
 * K-02 order of evaluation: fields already left for the team are dropped; every other
 * fragment is guarded (raw and spoken); a field blocked before is left for the team
 * now; a field blocked for the first time stops the proposal. Returns the arguments to
 * propose and the fields dropped from them, or the result that ends the call of the tool.
 */
async function screenFragments(
	ctx: ToolContext,
	input: Args,
): Promise<{ input: Args; dropped: string[] } | { result: ToolResult }> {
	const history = await fragmentHistory(ctx);
	const kept: Args = { ...input };
	const dropped: string[] = [];
	const firstTime: string[] = [];
	const again: string[] = [];
	const kinds = new Set<string>();
	for (const field of FRAGMENT_FIELDS) {
		const arg = FRAGMENT_ARG[field];
		const fragment = kept[arg];
		if (fragment === undefined) continue;
		if (history.left.has(field)) {
			delete kept[arg];
			dropped.push(field);
			continue;
		}
		const verdict = guardReadBackFragments(ctx, { [field]: fragment });
		if (verdict.ok) continue;
		if (history.blocked.has(field)) {
			delete kept[arg];
			dropped.push(field);
			again.push(field);
		} else {
			firstTime.push(field);
			for (const kind of verdict.violation_kinds) kinds.add(kind);
		}
	}
	const allLeft = [...new Set([...history.left, ...again])];
	if (again.length > 0) await leaveForTeam(ctx, again, allLeft);
	if (firstTime.length > 0) {
		await audit(ctx, "read_back_blocked", {
			tool_name: TOOL_NAME,
			fields: firstTime,
			violation_kinds: [...kinds],
		});
		return {
			result: {
				status: "needs_correction",
				code: "unsafe_read_back",
				data: {
					fields: firstTime,
					left_for_team: allLeft,
					guidance: ASK_AGAIN,
				},
			},
		};
	}
	return { input: kept, dropped };
}

export const saveCallerDetailsTool = defineTool({
	name: TOOL_NAME,
	scope: "public",
	description: describe(
		"Record the caller's own contact details (name, callback number, email, address, preferred contact method).",
		"Pass only what the caller said. Only the caller's own details: never details of another person.",
		CONFIRM_RULE,
	),
	args,
	tier: 2,
	payload,
	async execute(ctx, rawInput) {
		// G2: the tidied name and address are what is screened, read back and stored.
		const tidied: Args = { ...rawInput };
		if (tidied.full_name !== undefined)
			tidied.full_name = tidyFragment(tidied.full_name);
		if (tidied.address !== undefined)
			tidied.address = tidyFragment(tidied.address);
		const screened = await screenFragments(ctx, tidied);
		if ("result" in screened) return screened.result;
		const { input, dropped } = screened;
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
			if (dropped.length > 0) {
				return {
					status: "refused",
					code: "left_for_team",
					data: { fields: dropped, guidance: DO_NOT_ASK },
				};
			}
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
		const proposed = await proposeAction(ctx, TOOL_NAME, normalized, readBack);
		return dropped.length === 0
			? proposed
			: { ...proposed, data: { ...proposed.data, left_for_team: dropped } };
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
		return {
			status: "ok",
			data: { saved_fields: saved.fields },
			speak: OUTCOME.details_saved,
		};
	},
});
