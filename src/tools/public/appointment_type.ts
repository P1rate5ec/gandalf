import { z } from "zod";
import type { BusinessConfig } from "../../config/business.js";
import {
	APPOINTMENT_TYPES,
	type AppointmentMode,
	type AppointmentType,
	configuredTypes,
	SPOKEN_APPOINTMENT,
} from "../../domain/scheduling/index.js";
import { requestAppointment } from "../../services/appointment_requests.js";
import type { ConfirmedContact } from "../../services/contacts.js";
import type { ToolContext, ToolResult } from "../registry.js";
import { slotLabel } from "./common.js";

/** The one optional argument find_appointment_slots and book_appointment share. */
export const appointmentTypeArg = z
	.enum(APPOINTMENT_TYPES)
	.optional()
	.describe(
		"What the appointment is for. Needed only when the business has appointment types (the context lists them).",
	);

/** The same field in book_appointment's stored payload. */
export const appointmentTypePayload = z.enum(APPOINTMENT_TYPES).optional();

export type ResolvedType =
	| { ok: true; type?: AppointmentType; mode: AppointmentMode }
	| { ok: false; result: ToolResult };

/**
 * The type a call is about. No types configured: none, and everything behaves as without
 * types. Otherwise the named one, or the only one there is; a missing or unoffered type is
 * refused, never guessed.
 */
export function resolveType(
	config: BusinessConfig,
	given: AppointmentType | undefined,
): ResolvedType {
	const rules = config.scheduling.types;
	const types = configuredTypes(rules);
	if (types.length === 0) return { ok: true, mode: "act" };
	const type = given ?? (types.length === 1 ? types[0] : undefined);
	if (type === undefined)
		return {
			ok: false,
			result: {
				status: "needs_correction",
				code: "appointment_type_required",
				data: { types, fields: ["appointment_type"] },
			},
		};
	const rule = rules[type];
	if (rule === undefined)
		return {
			ok: false,
			result: {
				status: "unavailable",
				code: "type_not_offered",
				data: {
					types,
					guidance:
						"That kind of appointment is not offered: offer a callback instead.",
				},
			},
		};
	return { ok: true, type, mode: rule.mode };
}

/** "book an appointment" (no types), "book an estimate visit", "ask the team for a delivery slot". */
export function offerWords(resolved: ResolvedType & { ok: true }): string {
	const words =
		resolved.type === undefined
			? "an appointment"
			: SPOKEN_APPOINTMENT[resolved.type];
	return resolved.mode === "act"
		? `book ${words}`
		: `ask the team for ${words}`;
}

/** Said after the openings of a draft type. */
export const TEAM_CONFIRMS = "The team confirms the time before it is set.";

/**
 * The commit of a confirmed draft appointment: a task for the team, never a booking. Undefined
 * when the confirmed action is not a draft type (book_appointment then books it).
 */
export async function commitDraft(
	ctx: ToolContext,
	contact: ConfirmedContact,
	confirmed: {
		starts_at: string;
		purpose: string;
		appointment_type?: AppointmentType | undefined;
	},
): Promise<{ result: ToolResult } | { problem: string } | undefined> {
	const type = confirmed.appointment_type;
	if (type === undefined) return undefined;
	if (ctx.deps.config.scheduling.types[type]?.mode !== "draft")
		return undefined;
	const requested = await requestAppointment(ctx.deps, {
		call_id: ctx.call.call_id,
		contact_id: contact.contact_id,
		type,
		starts_at: new Date(confirmed.starts_at),
		purpose: confirmed.purpose,
	});
	if (!requested.ok) return { problem: requested.error.code };
	const label = slotLabel(ctx, requested.value);
	return {
		result: {
			status: "ok",
			code: "appointment_requested",
			data: { label, team_confirms: true },
			speak: `I've asked the team for ${SPOKEN_APPOINTMENT[type]} on ${label}. It's a request until they confirm it.`,
		},
	};
}
