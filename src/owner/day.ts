import { dayAndPast } from "../domain/owner_agent/schedule.js";
import { inTransaction, type ServiceDeps } from "../services/deps.js";
import { settleAnswersTick } from "../services/office/quote_answers.js";
import { recordEvent } from "../services/owner/agent_events.js";
import {
	claimDay,
	dueSchedules,
	fireSchedule,
} from "../services/owner/agent_schedules.js";
import { routineTick } from "../services/owner/routine_runs.js";
import { weeklyBriefTick } from "../services/owner/weekly_brief_send.js";
import {
	type BriefingKind,
	buildBriefing,
} from "../services/owner_day/briefing.js";
import { harvestUnanswered } from "../services/owner_day/unanswered.js";
import type { OwnerRunner } from "./runner.js";

/**
 * The owner's day, driven by the owner server's timer and the clock port: reminders, standing
 * tasks, routines' runs, and a briefing at a set business time while the owner's page is open. Nothing here
 * decides or approves; a standing task is a normal task and every gate in it still asks.
 *   OWNER_BRIEFING_AT  HH:MM, business time; unset is off
 *   OWNER_DEBRIEF_AT   HH:MM, business time; unset is off
 */

/** A page opened later than this after the time gets no briefing by itself that day. */
const LATEST_MINUTES = 180;

export interface DayOptions {
	readonly deps: ServiceDeps;
	readonly runner?: Pick<OwnerRunner, "id" | "hasRoom" | "adopt">;
	readonly pages_open: () => number;
	readonly briefing_at?: string;
	readonly debrief_at?: string;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The two settings; a value that is not HH:MM is a problem, by name. */
export function dayTimes(
	env: Readonly<Record<string, string | undefined>>,
	problems: string[],
): { briefing_at?: string; debrief_at?: string } {
	const at = (name: string): string | undefined => {
		const value = env[name] ?? "";
		if (value === "") return undefined;
		if (!CLOCK.test(value)) problems.push(`${name} is not a time (HH:MM)`);
		return value;
	};
	const briefing = at("OWNER_BRIEFING_AT");
	const debrief = at("OWNER_DEBRIEF_AT");
	return {
		...(briefing === undefined ? {} : { briefing_at: briefing }),
		...(debrief === undefined ? {} : { debrief_at: debrief }),
	};
}

/** Says a briefing on the owner's pages. Code's words; no model is asked. */
export async function sayBriefing(
	deps: ServiceDeps,
	kind: BriefingKind,
): Promise<string> {
	await harvestUnanswered(deps).catch(() => 0);
	const { words } = await buildBriefing(deps, kind);
	await recordEvent(deps.db, deps, { kind, speak: words });
	return words;
}

export class OwnerDay {
	#busy = false;
	constructor(private readonly o: DayOptions) {}

	/** Everything due now, once. A tick while one is running does nothing. */
	async tick(): Promise<void> {
		if (this.#busy) return;
		this.#busy = true;
		try {
			await this.#schedules();
			// Routines (D-156): the clock marks runs due; this starts them and follows them.
			await routineTick(this.o.deps, this.o.runner).catch(() => undefined);
			await this.#briefing("briefing", this.o.briefing_at);
			await this.#briefing("debrief", this.o.debrief_at);
			// The weekly brief (D-167): on the owner's chosen day and time, whether a page is open or not.
			await weeklyBriefTick(this.o.deps).catch(() => null);
			// Customers' answers on estimate links (FL-272, D-183): applied without anyone reading estimates.
			await settleAnswersTick(this.o.deps);
		} finally {
			this.#busy = false;
		}
	}

	async #schedules(): Promise<void> {
		const { deps, runner } = this.o;
		for (const id of await dueSchedules(deps)) {
			// No model, or four tasks running: a standing task stays due.
			const room = runner?.hasRoom() === true ? runner.id : undefined;
			const fired = await fireSchedule(deps, id, room);
			if (fired?.kind === "standing") runner?.adopt(fired.task_id);
		}
	}

	async #briefing(kind: BriefingKind, time: string | undefined): Promise<void> {
		if (time === undefined || this.o.pages_open() === 0) return;
		const { deps } = this.o;
		const at = dayAndPast(time, deps.config.locale.timezone, deps.clock.now());
		if (at === undefined || !at.past || at.minutes_late > LATEST_MINUTES)
			return;
		await harvestUnanswered(deps).catch(() => 0);
		await inTransaction(deps, async (tx, txDeps) => {
			if (!(await claimDay(tx, txDeps, kind, at.day))) return;
			const { words } = await buildBriefing(txDeps, kind);
			await recordEvent(tx, txDeps, { kind, speak: words });
		});
	}
}
