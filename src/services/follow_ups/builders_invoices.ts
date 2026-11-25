import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { invoices } from "../../db/schema.js";
import {
	addDays,
	dateKey,
	localDate,
	startOfLocalDay,
	wordsForInstant,
} from "../../domain/automations/run/local_days.js";
import { formatMoneyForSpeech } from "../../domain/pricing/index.js";
import type { FollowUpContext } from "./context.js";
import {
	type Builder,
	DAY_MS,
	type Draft,
	draft,
	firstReason,
	MAX_SOURCES,
	recipientsOf,
} from "./drafts.js";

/*
 * Invoice reminders (EXTRA_ITEMS, outside the 30). An issued invoice that is still owed, at
 * the days the owner set from its due day. Off until its own switch is on; nothing goes until
 * the number of reminders per invoice (setting `caps`) and the days are set, and each one
 * waits for the owner's yes to its exact words. It states what is open on the invoice and
 * asks for no payment and no card.
 */

/** The local day `days` from the due day, as instants [start, end). */
function markOf(
	ctx: FollowUpContext,
	due_at: number,
	days: number,
): { start: number; end: number } | undefined {
	/* due_at is the end of the due day, so the instant before it is in that day. */
	const due = localDate(due_at - 1, ctx.timezone);
	if (due === undefined) return undefined;
	const day = addDays(due, days);
	const start = startOfLocalDay(day, ctx.timezone);
	const end = startOfLocalDay(addDays(day, 1), ctx.timezone);
	return start === undefined || end === undefined ? undefined : { start, end };
}

const dayWords = (ctx: FollowUpContext, due_at: number) =>
	wordsForInstant(due_at - 1, ctx.timezone)?.replace(/\s+at\s.*$/, "");

export const invoiceDue: Builder = {
	needs: ["invoice_reminder_days"],
	async drafts(ctx, source_id) {
		const days = ctx.settings.invoice_reminder_days;
		if (days === undefined) return [];
		const rows = await ctx.deps.db
			.select()
			.from(invoices)
			.where(
				source_id === undefined
					? and(
							inArray(invoices.state, ["issued", "part_paid"]),
							isNotNull(invoices.dueAt),
						)
					: eq(invoices.id, source_id),
			)
			.limit(MAX_SOURCES);
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.contactId),
		);
		const out: Draft[] = [];
		for (const row of rows) {
			const recipient = people.get(row.contactId);
			if (recipient === undefined || row.dueAt === null) continue;
			const due = row.dueAt.getTime();
			const zoned = localDate(due - 1, ctx.timezone);
			for (const day of [...new Set(days)].sort((a, b) => a - b)) {
				const mark = markOf(ctx, due, day);
				if (mark === undefined || zoned === undefined) continue;
				const open = ctx.now_ms >= mark.start && ctx.now_ms < mark.end;
				if (source_id === undefined && !open) continue;
				out.push(
					draft({
						trigger: "invoice_due",
						source_id: row.id,
						entity: "invoice",
						subject_id: row.id,
						occurrence: `due-${dateKey(zoned)}-day-${day}`,
						recipient,
						started_at: (row.issuedAt ?? row.createdAt).getTime(),
						due_at: mark.start,
						/* The owner has a day to answer before it would be out of date. */
						latest_at: mark.end + DAY_MS - 1000,
						facts: {
							invoice_number: String(row.number),
							amount_due: `${formatMoneyForSpeech(row.totalMinor - row.paidMinor, row.currency)} ${row.currency}`,
							due_date: dayWords(ctx, due),
						},
						excluded: firstReason(
							[
								!["issued", "part_paid"].includes(row.state),
								"invoice_not_owed",
							],
							[row.disputedAt !== null, "invoice_disputed"],
						),
						offer: { kind: "invoice", version_id: row.id },
					}),
				);
			}
		}
		return out;
	},
};
