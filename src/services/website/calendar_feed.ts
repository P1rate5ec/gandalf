import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import {
	appointments,
	calendarFeeds,
	contacts,
	jobSites,
	leads,
} from "../../db/schema.js";
import { type CalendarEvent, calendarText } from "../../domain/calendar/ics.js";
import { OWNER_APPOINTMENT } from "../../domain/scheduling/index.js";
import type { ServiceDeps } from "../deps.js";

/*
 * The feed of visits a calendar program reads. Whoever holds the secret link reads it, so it says
 * a first name and a configured area and no more, unless calendar_details is "full". The visit
 * number is never in it: it would let the holder of the link move visits.
 */

const DAY_MS = 86_400_000;
const PAST_DAYS = 30;
const FUTURE_DAYS = 400;
const MAX_EVENTS = 1000;
const USED_EVERY_MS = 3_600_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function calendarTokenHash(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

/** "Dana" of "Dana Reyes"; nothing that is not a name. */
function firstName(full: string | null): string | undefined {
	const first = full?.trim().split(/\s+/)[0]?.slice(0, 30);
	return first !== undefined && /^\p{L}[\p{L}\p{M}'’.-]*$/u.test(first)
		? first
		: undefined;
}

/** A configured area that the address names in whole words; the address itself is not told. */
export function areaOf(
	address: string | undefined,
	areas: readonly string[],
): string | undefined {
	if (address === undefined) return undefined;
	const words = (text: string) =>
		` ${text
			.toLowerCase()
			.split(/[^\p{L}\p{N}]+/u)
			.join(" ")} `;
	const within = words(address);
	return [...areas]
		.sort((a, b) => b.length - a.length)
		.find((area) => words(area).trim() !== "" && within.includes(words(area)));
}

/** "Estimate visit" when the booking service wrote that kind, else "Visit". */
function kindOf(purpose: string | null): string {
	return (
		Object.values(OWNER_APPOINTMENT).find((name) =>
			purpose?.startsWith(`${name}: `),
		) ?? "Visit"
	);
}

async function events(deps: ServiceDeps): Promise<CalendarEvent[]> {
	const { website } = deps.config;
	const now = deps.clock.now().getTime();
	const rows = await deps.db
		.select({ visit: appointments, contact: contacts, lead: leads })
		.from(appointments)
		.innerJoin(contacts, eq(contacts.id, appointments.contactId))
		.leftJoin(leads, eq(leads.id, appointments.leadId))
		.where(
			and(
				eq(appointments.status, "booked"),
				gt(appointments.endsAt, new Date(now - PAST_DAYS * DAY_MS)),
				lt(appointments.startsAt, new Date(now + FUTURE_DAYS * DAY_MS)),
			),
		)
		.orderBy(asc(appointments.startsAt))
		.limit(MAX_EVENTS);
	const ids = [...new Set(rows.map((r) => r.contact.id))];
	const sites =
		ids.length === 0
			? []
			: await deps.db
					.select()
					.from(jobSites)
					.where(inArray(jobSites.contactId, ids))
					.orderBy(desc(jobSites.createdAt));
	return rows.map(({ visit, contact, lead }) => {
		const gone = contact.deletedAt !== null;
		const address = gone
			? undefined
			: (lead?.locationText ??
				sites.find((site) => site.contactId === contact.id)?.addressText ??
				undefined);
		const full = website.calendar_details === "full" && !gone;
		const name = gone
			? undefined
			: full
				? (contact.fullName ?? undefined)
				: firstName(contact.fullName);
		const area = areaOf(address, website.areas);
		const who = [name, area].filter((part) => part !== undefined).join(", ");
		return {
			uid: `${visit.id}@visits`,
			starts_at: visit.startsAt,
			ends_at: visit.endsAt,
			changed_at: visit.updatedAt,
			summary: `${kindOf(visit.purpose)}${who === "" ? "" : `: ${who}`}`,
			...(full
				? {
						location: address,
						description: [
							visit.purpose,
							contact.phoneE164 ?? contact.phoneRaw,
							contact.email,
						]
							.filter((part) => part !== null)
							.join("\n"),
					}
				: {}),
		};
	});
}

/** The feed for a live link; undefined for a link that is unknown or revoked. */
export async function readCalendarFeed(
	deps: ServiceDeps,
	token: string,
): Promise<string | undefined> {
	if (!TOKEN.test(token)) return undefined;
	const now = deps.clock.now();
	const hash = calendarTokenHash(token);
	const live = and(
		eq(calendarFeeds.tokenHash, hash),
		isNull(calendarFeeds.revokedAt),
	);
	const [feed] = await deps.db.select().from(calendarFeeds).where(live);
	if (feed === undefined) return undefined;
	await deps.db
		.update(calendarFeeds)
		.set({ lastUsedAt: now })
		.where(
			and(
				live,
				or(
					isNull(calendarFeeds.lastUsedAt),
					lt(calendarFeeds.lastUsedAt, new Date(now.getTime() - USED_EVERY_MS)),
				),
			),
		);
	return calendarText({
		name: deps.config.business.name,
		events: await events(deps),
	});
}
