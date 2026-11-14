import type { SessionLogger } from "../../receptionist/types.js";
import type { ServiceDeps } from "../../services/deps.js";
import { closeOrphans } from "./session_lost.js";

/**
 * Task 13, fix round 1: the idle sweep's orphan pass (split out of live_calls.ts, 400-line
 * rule). Ruling S: it gives `idle_ms`, so an open call active within the idle time is left
 * alone. U.2: one pass at a time; a scheduled tick while a pass runs skips it, and an awaited
 * sweep waits for the running pass, then runs its own. Never rejects (`closeOrphans`).
 */
export class OrphanPass {
	private running: Promise<void> | undefined;

	constructor(
		private readonly services: ServiceDeps,
		private readonly logger: SessionLogger | undefined,
		private readonly idle_ms: number,
	) {}

	async run(live_call_ids: readonly string[], wait: boolean): Promise<void> {
		if (this.running !== undefined) {
			if (!wait) return;
			await this.running;
		}
		const options = { idle_ms: this.idle_ms };
		const pass: Promise<void> = closeOrphans(
			this.services,
			live_call_ids,
			this.logger,
			options,
		).finally(() => {
			if (this.running === pass) this.running = undefined;
		});
		this.running = pass;
		if (wait) await pass;
	}
}
