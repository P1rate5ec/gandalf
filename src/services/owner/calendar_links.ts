import { randomBytes } from "node:crypto";
import { desc, isNull } from "drizzle-orm";
import { calendarFeeds } from "../../db/schema.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { calendarTokenHash } from "../website/calendar_feed.js";

/*
 * The owner's secret calendar link. One is live at a time; making a new one ends the old one. The
 * link is told once, when it is made: only its hash is stored.
 */

export interface LiveCalendarLink {
	readonly created_at: Date;
	readonly last_used_at: Date | null;
}

async function revokeLive(deps: ServiceDeps): Promise<number> {
	const ended = await deps.db
		.update(calendarFeeds)
		.set({ revokedAt: deps.clock.now() })
		.where(isNull(calendarFeeds.revokedAt))
		.returning({ id: calendarFeeds.id });
	for (const { id } of ended)
		await recordAudit(deps.db, {
			actor_type: "owner",
			action: "calendar_link_revoked",
			entity_type: "calendar_feed",
			entity_id: id,
			at: deps.clock.now(),
		});
	return ended.length;
}

export async function createCalendarLink(
	deps: ServiceDeps,
): Promise<
	| { ok: true; link: string; replaced: number }
	| { ok: false; code: "no_site_address" }
> {
	const { address } = deps.config.website;
	if (address === undefined) return { ok: false, code: "no_site_address" };
	const token = randomBytes(32).toString("base64url");
	const replaced = await inTransaction(deps, async (tx, txDeps) => {
		const ended = await revokeLive(txDeps);
		const id = txDeps.ids.uuid();
		await tx.insert(calendarFeeds).values({
			id,
			tokenHash: calendarTokenHash(token),
			createdAt: deps.clock.now(),
		});
		await recordAudit(tx, {
			actor_type: "owner",
			action: "calendar_link_created",
			entity_type: "calendar_feed",
			entity_id: id,
			at: deps.clock.now(),
		});
		return ended;
	});
	return { ok: true, link: `${address}/calendar/${token}.ics`, replaced };
}

export function revokeCalendarLink(deps: ServiceDeps): Promise<number> {
	return inTransaction(deps, (_tx, txDeps) => revokeLive(txDeps));
}

export async function showCalendarLink(
	deps: ServiceDeps,
): Promise<LiveCalendarLink | undefined> {
	const [live] = await deps.db
		.select()
		.from(calendarFeeds)
		.where(isNull(calendarFeeds.revokedAt))
		.orderBy(desc(calendarFeeds.createdAt));
	return live === undefined
		? undefined
		: { created_at: live.createdAt, last_used_at: live.lastUsedAt };
}
