import { z } from "zod";
import {
	askedDayReason,
	describeAskedDay,
	describeAvailability,
} from "../../domain/scheduling/index.js";
import { findSlots, schedulingRules } from "../../services/booking.js";
import { defineTool } from "../registry.js";
import {
	appointmentTypeArg,
	resolveType,
	TEAM_CONFIRMS,
} from "./appointment_type.js";
import { describe } from "./common.js";

const MAX_SLOTS = 5;
const date = z.iso.date();

const args = z.strictObject({
	from_date: date
		.optional()
		.describe("First local date (YYYY-MM-DD) the caller is interested in."),
	to_date: date.optional().describe("Last local date (YYYY-MM-DD), inclusive."),
	appointment_type: appointmentTypeArg,
});

function startOfLocalDay(day: string, timezone: string): Date {
	const zoned = Temporal.PlainDate.from(day).toZonedDateTime({
		timeZone: timezone,
	});
	return new Date(zoned.epochMilliseconds);
}

function nextLocalDay(day: string, timezone: string): Date {
	return startOfLocalDay(
		Temporal.PlainDate.from(day).add({ days: 1 }).toString(),
		timezone,
	);
}

export const findAppointmentSlotsTool = defineTool({
	name: "find_appointment_slots",
	scope: "public",
	description: describe(
		"Find open times for an estimate visit or appointment. Offer only times this tool returns; pass the chosen slot's starts_at unchanged to book_appointment.",
		"When the asked day cannot be booked, data.reason says why (closed_day: no visits that day; beyond_window: past data.max_days_ahead) and slots are already the next real openings; the system has said both, so do not search again for the same day.",
		"Status unavailable means self-service booking is not set up: offer a callback instead.",
	),
	args,
	tier: 0,
	async execute(ctx, input) {
		const resolved = resolveType(ctx.deps.config, input.appointment_type);
		if (!resolved.ok) return resolved.result;
		const { type, mode } = resolved;
		const rules = schedulingRules(ctx.deps.config, type);
		if (!rules.ok)
			return { status: "unavailable", code: "scheduling_not_configured" };
		const timezone = rules.value.timezone;
		if (
			input.from_date !== undefined &&
			input.to_date !== undefined &&
			input.to_date < input.from_date
		) {
			return {
				status: "needs_correction",
				code: "invalid_range",
				data: { fields: ["to_date"] },
			};
		}
		const now = ctx.deps.clock.now();
		// td-fix F-4: an asked day that cannot be booked gets its reason, then the next real
		// openings: from now when it is past the window, from that day on when it is closed.
		const asked =
			input.from_date === undefined
				? undefined
				: askedDayReason(rules.value, input.from_date, now);
		const search = (from?: string, to?: string) =>
			findSlots(ctx.deps, {
				...(from !== undefined
					? { from: startOfLocalDay(from, timezone) }
					: {}),
				...(to !== undefined ? { to: nextLocalDay(to, timezone) } : {}),
				limit: MAX_SLOTS,
				...(type === undefined ? {} : { type }),
			});
		let found =
			asked?.reason === "beyond_window"
				? await search()
				: await search(input.from_date, input.to_date);
		if (
			asked?.reason === "closed_day" &&
			found.status === "ok" &&
			found.slots.length === 0
		)
			found = await search(input.from_date);
		if (found.status !== "ok")
			return { status: "unavailable", code: "scheduling_not_configured" };
		const openings = describeAvailability(found.slots, timezone, now);
		const spoken =
			asked === undefined ? openings : `${describeAskedDay(asked)} ${openings}`;
		const teamConfirms = mode === "draft" && found.slots.length > 0;
		return {
			status: "ok",
			data: {
				...(type === undefined
					? {}
					: { appointment_type: type, team_confirms: mode === "draft" }),
				...(asked === undefined ? {} : { reason: asked.reason }),
				...(asked?.reason === "beyond_window"
					? { max_days_ahead: asked.max_days_ahead }
					: {}),
				slots: found.slots.map((slot) => ({
					starts_at: slot.starts_at.toISOString(),
					label: slot.local_label,
				})),
			},
			speak: teamConfirms ? `${spoken} ${TEAM_CONFIRMS}` : spoken,
		};
	},
});
