import { randomUUID } from "node:crypto";
import {
	DEFAULT_ACTIONS_PER_MINUTE,
	DEFAULT_ACTIONS_PER_SESSION,
	DEFAULT_SESSION_MS,
} from "../../domain/computer_use/policy.js";

/**
 * "One spoken yes per task" (the owner, 2026-11-24): the tasks that may use the computer now.
 * Held in this process only, so a restart ends every one of them. Only the registry opens one,
 * after it claimed the owner's approval.
 */

export const CONTROL_ACTION = "computer_task";
export const CONTROL_MINUTES = DEFAULT_SESSION_MS / 60_000;
export const CONTROL_SUMMARY =
	"control the computer for this task. Sending, spending, deleting, permissions and anything unclear still ask each time";

/** The only tools a grant can cover. */
export const CONTROLLED: ReadonlySet<string> = new Set([
	"computer_act",
	"browser_open",
]);

export type GrantEnd =
	| "task_ended"
	| "stopped"
	| "killed"
	| "expired"
	| "session_limit";

interface Grant {
	readonly id: string;
	readonly until: number;
	acts: number;
	recent: number[];
}

export interface GrantView {
	readonly grant_id: string;
	readonly task_id: string;
	readonly seconds_left: number;
}

export class ComputerGrants {
	readonly #live = new Map<string, Grant>();
	readonly #declined = new Set<string>();
	readonly #ended: { task_id: string; grant_id: string; why: GrantEnd }[] = [];
	/** Another process asks under another key, so an old yes is never found again. */
	readonly boot = randomUUID();
	#asked = 0;

	nextKey(): string {
		return `control.${this.boot}.${++this.#asked}`;
	}

	open(task_id: string, id: string, now: number): void {
		this.#live.set(task_id, {
			id,
			until: now + DEFAULT_SESSION_MS,
			acts: 0,
			recent: [],
		});
	}

	live(task_id: string, now: number): { id: string } | undefined {
		const grant = this.#live.get(task_id);
		if (grant === undefined) return undefined;
		if (now < grant.until) return grant;
		this.end(task_id, "expired");
		return undefined;
	}

	/** Whether one more act may run now; counts nothing. */
	refuse(task_id: string, now: number): string | undefined {
		if (this.live(task_id, now) === undefined) return "no_grant";
		const grant = this.#live.get(task_id) as Grant;
		grant.recent = grant.recent.filter((at) => now - at < 60_000);
		return grant.recent.length >= DEFAULT_ACTIONS_PER_MINUTE
			? "rate_limited"
			: undefined;
	}

	count(task_id: string, now: number): void {
		const grant = this.#live.get(task_id);
		if (grant === undefined) return;
		grant.recent.push(now);
		if (++grant.acts >= DEFAULT_ACTIONS_PER_SESSION)
			this.end(task_id, "session_limit");
	}

	end(task_id: string, why: GrantEnd): void {
		const grant = this.#live.get(task_id);
		if (grant === undefined) return;
		this.#live.delete(task_id);
		this.#ended.push({ task_id, grant_id: grant.id, why });
	}

	endAll(why: GrantEnd): void {
		for (const task_id of [...this.#live.keys()]) this.end(task_id, why);
	}

	/** What ended since the last call, for the audit. */
	takeEnded() {
		return this.#ended.splice(0);
	}

	decline(task_id: string): void {
		this.#declined.add(task_id);
	}

	declined(task_id: string): boolean {
		return this.#declined.has(task_id);
	}

	forget(task_id: string): void {
		this.#declined.delete(task_id);
	}

	list(now: number): GrantView[] {
		return [...this.#live].flatMap(([task_id, grant]) =>
			now < grant.until
				? [
						{
							grant_id: grant.id,
							task_id,
							seconds_left: Math.ceil((grant.until - now) / 1000),
						},
					]
				: [],
		);
	}
}
