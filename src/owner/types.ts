import type { LlmClient } from "../adapters/llm/port.js";
import type { ServiceDeps } from "../services/deps.js";
import type { RunRow } from "../services/owner/agent_runs.js";
import type { OwnerToolRegistry } from "../tools/owner/registry.js";
import type { OwnerControl, OwnerToolContext } from "../tools/owner/types.js";

/** Limits code enforces; reaching one ends the run or the task, whatever the model wants. */
export interface OwnerBudgets {
	/** Model turns of one run. */
	readonly run_turns: number;
	/** Milliseconds one run may work; waiting for the owner does not count. */
	readonly run_ms: number;
	readonly run_tokens: number;
	/** Over every run of a task: the cost budget, in tokens. */
	readonly task_turns: number;
	readonly task_tokens: number;
	readonly task_runs: number;
	/** One model turn. */
	readonly turn_ms: number;
	readonly turn_output_tokens: number;
	/** A session larger than this (estimated) is compacted before its next turn. */
	readonly context_tokens: number;
}

export const DEFAULT_BUDGETS: OwnerBudgets = Object.freeze({
	run_turns: 40,
	run_ms: 15 * 60_000,
	run_tokens: 400_000,
	task_turns: 150,
	task_tokens: 1_500_000,
	task_runs: 24,
	turn_ms: 120_000,
	turn_output_tokens: 4000,
	context_tokens: 60_000,
});

export type Devices = Pick<
	OwnerToolContext,
	| "resale"
	| "workspace"
	| "shell"
	| "computer"
	| "computerKilled"
	| "skills"
	| "business_file"
	| "practice"
	| "payments"
>;

export interface RunnerOptions {
	readonly deps: ServiceDeps;
	readonly llm: LlmClient;
	/** For the cheap steps (compaction summaries); the main model when not given. */
	readonly cheap_llm?: LlmClient;
	readonly registry: OwnerToolRegistry;
	readonly devices?: Devices;
	readonly budgets?: Partial<OwnerBudgets>;
	readonly poll_ms?: number;
	readonly heartbeat_ms?: number;
}

/** Everything an agent run needs, for one task. */
export interface TaskHost {
	readonly deps: ServiceDeps;
	readonly llm: LlmClient;
	readonly cheap_llm: LlmClient;
	readonly registry: OwnerToolRegistry;
	readonly devices: Devices;
	readonly budgets: OwnerBudgets;
	readonly poll_ms: number;
	readonly task_id: string;
	readonly signal: AbortSignal;
	readonly control: OwnerControl;
	/** The question for control of the computer, while one is open. */
	readonly asking_control: Map<string, Promise<unknown>>;
	/** The last saved session of each run, stored again with a question it asks. */
	readonly checkpoints: Map<string, { session_id: string; messages: unknown }>;
	/** The tools this run may call, cut to what exists now. */
	allowed(run: RunRow): Promise<readonly string[]>;
	system(run: RunRow): Promise<string>;
}

export interface RunEnd {
	readonly state: "done" | "failed" | "over_budget" | "stopped";
	readonly text: string;
	readonly code?: string;
}

export type HaltReason = "stop" | "shutdown" | "lost";

/** The task was stopped, taken over, or the runner is closing. Unwinds every agent of it. */
export class Halt extends Error {
	readonly reason: HaltReason;
	constructor(reason: HaltReason) {
		super(`owner agent halted (${reason})`);
		this.name = "Halt";
		this.reason = reason;
	}
}

export function throwIfHalted(signal: AbortSignal): void {
	if (signal.aborted)
		throw signal.reason instanceof Halt ? signal.reason : new Halt("shutdown");
}

/** Resolves after `ms`, or rejects with the halt. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const stop = () => {
			clearTimeout(timer);
			reject(
				signal.reason instanceof Halt ? signal.reason : new Halt("shutdown"),
			);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", stop);
			resolve();
		}, ms);
		if (signal.aborted) stop();
		else signal.addEventListener("abort", stop, { once: true });
	});
}
