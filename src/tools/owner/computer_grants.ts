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
	/** D-134: hosts the owner approved a page on exactly, under this grant. */
	readonly hosts: Set<string>;
	/** D-134: what was typed on each page (origin) under this grant, not yet shown and approved. */
	readonly typed: Map<string, Typed>;
	/**
	 * Which page's typed text an exact ask showed, by the call it was asked for, and up to where:
	 * the place in everything ever typed on that page when the ask was made.
	 */
	readonly shown: Map<string, { readonly page: string; readonly upTo: number }>;
	/** How many characters typed on each page were already shown and approved, and cleared. */
	readonly cleared: Map<string, number>;
}

/**
 * What was typed on one page since the last approved ask that showed it. The text is capped and
 * keeps its latest part; the count and the cut flag are never capped, so filler cannot launder
 * what came before it out of the memory.
 */
export interface Typed {
	/** The latest MAX_TYPED characters. */
	readonly text: string;
	/** Every character typed, counted before any cap, folding or trimming. */
	readonly total: number;
	/** The start of what was typed is no longer in `text`. */
	readonly cut: boolean;
}

/** The most typed text remembered per page, in characters: the latest part is kept. */
export const MAX_TYPED = 4000;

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
			hosts: new Set(),
			typed: new Map(),
			shown: new Map(),
			cleared: new Map(),
		});
	}

	/** The hosts approved exactly under the task's live grant; none without one. */
	approvedHosts(task_id: string, now: number): string[] {
		const grant = this.live(task_id, now);
		return grant === undefined ? [] : [...(grant as Grant).hosts];
	}

	/** The owner approved a page on this host exactly: it is plain for the rest of this grant. */
	approveHost(task_id: string, host: string, now: number): void {
		(this.live(task_id, now) as Grant | undefined)?.hosts.add(host);
	}

	/** What was typed on this page under the task's grant; undefined if nothing was. */
	typedOn(task_id: string, page: string): Typed | undefined {
		return this.#live.get(task_id)?.typed.get(page);
	}

	remember(task_id: string, page: string, text: string): void {
		const grant = this.#live.get(task_id);
		if (grant === undefined || text === "") return;
		const was = grant.typed.get(page) ?? { text: "", total: 0, cut: false };
		const all = [...`${was.text}${text}`];
		grant.typed.set(page, {
			text: all.slice(-MAX_TYPED).join(""),
			total: was.total + [...text].length,
			cut: was.cut || all.length > MAX_TYPED,
		});
	}

	/** An exact ask for this call showed what was typed on this page so far. */
	showed(task_id: string, call_key: string, page: string): void {
		const grant = this.#live.get(task_id);
		if (grant === undefined) return;
		const upTo =
			(grant.cleared.get(page) ?? 0) + (grant.typed.get(page)?.total ?? 0);
		grant.shown.set(call_key, { page, upTo });
	}

	/**
	 * The owner approved the call whose ask showed a page's typed text: that much of it is known,
	 * and leaves the page's memory. Text typed after the ask was made is kept, with its own count
	 * (and cut flag, when the memory no longer holds all of it). Says which page it cleared.
	 */
	approvedShown(task_id: string, call_key: string): string | undefined {
		const grant = this.#live.get(task_id);
		const shown = grant?.shown.get(call_key);
		if (grant === undefined || shown === undefined) return undefined;
		grant.shown.delete(call_key);
		const { page, upTo } = shown;
		const cleared = grant.cleared.get(page) ?? 0;
		const was = grant.typed.get(page);
		const drop = Math.min(upTo - cleared, was?.total ?? 0);
		if (was === undefined || drop <= 0) return page;
		grant.cleared.set(page, cleared + drop);
		const left = was.total - drop;
		if (left <= 0) {
			grant.typed.delete(page);
			return page;
		}
		const kept = [...was.text];
		grant.typed.set(page, {
			text: kept.slice(-Math.min(left, kept.length)).join(""),
			total: left,
			cut: left > kept.length,
		});
		return page;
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
