import type { AppointmentType, Slot } from "../../domain/scheduling/index.js";
import { findSlots } from "../../services/booking.js";
import type { SiteContext } from "./context.js";
import { html, type SafeHtml } from "./html.js";

const PER_PAGE = 20;
const DAY_MS = 86_400_000;

export interface SlotPage {
	readonly slots: readonly Slot[];
	readonly timezone: string;
	/** Where the next page begins; null on the last. */
	readonly next_from: number | null;
}

/** "?from=" of a later page: a time in milliseconds, never before now or past any calendar. */
export function pageStart(ctx: SiteContext, given: unknown): Date {
	const now = ctx.services.clock.now().getTime();
	const asked = typeof given === "string" ? Number(given) : Number.NaN;
	return new Date(
		Number.isSafeInteger(asked) && asked > now && asked < now + 400 * DAY_MS
			? asked
			: now,
	);
}

export async function slotPage(
	ctx: SiteContext,
	type: AppointmentType | undefined,
	from: Date,
): Promise<SlotPage | null> {
	const found = await findSlots(ctx.services, {
		from,
		limit: PER_PAGE,
		...(type === undefined ? {} : { type }),
	});
	if (found.status !== "ok") return null;
	const last = found.slots.at(-1);
	return {
		slots: found.slots,
		timezone: found.timezone,
		next_from:
			found.slots.length < PER_PAGE || last === undefined
				? null
				: last.starts_at.getTime() + 1,
	};
}

/** Real openings as radio buttons, grouped by day, in the business's own time. */
export function slotChoices(
	page: SlotPage,
	chosen: string,
	error: string | undefined,
	laterHref: string | null,
): SafeHtml {
	const day = new Intl.DateTimeFormat("en-CA", {
		timeZone: page.timezone,
		weekday: "long",
		month: "long",
		day: "numeric",
	});
	const time = new Intl.DateTimeFormat("en-CA", {
		timeZone: page.timezone,
		hour: "numeric",
		minute: "2-digit",
		hour12: true,
	});
	const days = new Map<string, Slot[]>();
	for (const slot of page.slots) {
		const key = day.format(slot.starts_at);
		days.set(key, [...(days.get(key) ?? []), slot]);
	}
	if (page.slots.length === 0)
		return html`<div class="notice" id="starts_at"><p>There are no open times to choose from right now.</p></div>`;
	return html`<div id="starts_at" tabindex="-1">${error === undefined ? "" : html`<p class="error" id="starts_at-error">${error}</p>`}
${[...days].map(
	([name, slots]) =>
		html`<fieldset><legend>${name}</legend><div class="slots">${slots.map(
			(slot) => {
				const value = slot.starts_at.toISOString();
				return html`<label class="slot"><input type="radio" name="starts_at" value="${value}" required${value === chosen ? html` checked` : ""}><span>${time.format(slot.starts_at)}</span></label>`;
			},
		)}</div></fieldset>`,
)}
<p class="muted">Times are in ${page.timezone.replaceAll("_", " ")}.${page.next_from === null || laterHref === null ? "" : html` <a href="${laterHref}${String(page.next_from)}">Later times</a>`}</p></div>`;
}
