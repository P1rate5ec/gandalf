import { eq } from "drizzle-orm";
import {
	weeklyBriefSettings as briefTable,
	ownerAgentScheduleFires,
} from "../../db/schema.js";
import { nextRunAfter } from "../../domain/recurring/index.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import {
	buildWeeklyBrief,
	weeklyBriefSettings,
} from "../reports/weekly_brief.js";
import { recordEvent } from "./agent_events.js";

/*
 * Sending the weekly brief (D-167), from the owner's processes only (the owner server's day timer
 * and the phone API's timer): its words go on the owner agent's event stream as a briefing.
 */

/**
 * OWNER ONLY (writes the owner agent's event stream). Sends the weekly brief when it is due: once
 * per due time across every process, then the next one is set. Returns the words sent, or null.
 */
export async function weeklyBriefTick(
	deps: ServiceDeps,
): Promise<string | null> {
	const settings = await weeklyBriefSettings(deps);
	const now = deps.clock.now();
	if (
		!settings.enabled ||
		settings.next_run_at === null ||
		settings.next_run_at > now
	)
		return null;
	const due = settings.next_run_at;
	const next = nextRunAfter(
		{ kind: "weekly", days: [settings.weekday], time: settings.at },
		settings.timezone,
		now,
	);
	const brief = await buildWeeklyBrief(deps);
	return inTransaction(deps, async (tx, txDeps) => {
		const claimed = await tx
			.insert(ownerAgentScheduleFires)
			.values({
				scheduleKey: "weekly_brief",
				dueKey: due.toISOString(),
				firedAt: now,
			})
			.onConflictDoNothing()
			.returning({ key: ownerAgentScheduleFires.scheduleKey });
		if (claimed.length === 0) return null;
		// The settings may have changed while the brief was built: only this due time is sent.
		const [still] = await tx
			.select({ next: briefTable.nextRunAt })
			.from(briefTable)
			.where(eq(briefTable.id, 1))
			.for("update");
		if (still?.next?.getTime() !== due.getTime()) return null;
		await recordEvent(tx, txDeps, { kind: "briefing", speak: brief.words });
		await tx
			.update(briefTable)
			.set({
				nextRunAt: next ?? null,
				lastSentAt: now,
				enabled: next !== undefined,
			})
			.where(eq(briefTable.id, 1));
		return brief.words;
	});
}
