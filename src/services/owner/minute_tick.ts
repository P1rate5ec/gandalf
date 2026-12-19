import type { ServiceDeps } from "../deps.js";
import { settleAnswersTick } from "../office/quote_answers.js";
import { weeklyBriefTick } from "./weekly_brief_send.js";

/*
 * What the phone API does by itself each minute (`pnpm phone:api`; the owner server does the same
 * from its day tick, src/owner/day.ts): customers' answers on estimate links are settled (FL-272,
 * D-183) and the weekly brief is sent when due (D-167). Each part fails alone and never throws.
 */

export const MINUTE_TICK_MS = 60_000;

/** OWNER ONLY (the weekly brief writes the owner agent's event stream). */
export async function ownerMinuteTick(deps: ServiceDeps): Promise<void> {
	await settleAnswersTick(deps);
	await weeklyBriefTick(deps).catch(() => null);
}
