import type { OwnerTaskSource } from "../domain/owner_agent/vocabulary.js";
import { closeOpenApprovals } from "../services/owner/agent_approvals.js";
import { withdrawQuestions } from "../services/owner/agent_questions.js";
import {
	createRun,
	endLiveRuns,
	listRuns,
	type RunRow,
} from "../services/owner/agent_runs.js";
import { attachedSkills } from "../services/owner/agent_skills.js";
import {
	findSpecialist,
	getSpecialist,
	noteSpecialistUse,
} from "../services/owner/agent_specialists.js";
import {
	adoptSilentTasks,
	conversationSoFar,
	createTask,
	getTask,
	heartbeat,
	releaseTasks,
	requestStop,
	setTaskState,
} from "../services/owner/agent_tasks.js";
import { changedSinceForOpening } from "../services/owner_day/changed_since.js";
import { CONTROL_ACTION } from "../tools/owner/computer_grants.js";
import {
	ASK_OWNER,
	ORCHESTRATOR_TOOL_NAMES,
	withheldTools,
} from "../tools/owner/index.js";
import type {
	OwnerCallRef,
	OwnerControl,
	OwnerToolResult,
} from "../tools/owner/types.js";
import { ask, runAgent } from "./agent.js";
import {
	changedSinceText,
	openingText,
	orchestratorSystem,
	specialistSystem,
	withClock,
} from "./prompts.js";
import {
	DEFAULT_BUDGETS,
	Halt,
	type HaltReason,
	type OwnerBudgets,
	type RunnerOptions,
	type TaskHost,
} from "./types.js";

export type { RunnerOptions } from "./types.js";

export type SubmitResult =
	| { ok: true; task_id: string }
	| { ok: false; code: "empty" | "too_long" | "busy" };

const MAX_TEXT = 8000;
const MAX_LIVE_TASKS = 4;

/**
 * Runs the owner's tasks. `submit` takes plain text, so the page, the terminal and (later) a
 * voice client call the same function. Every task belongs to one runner by its heartbeat; a
 * task whose runner fell silent is taken over and resumed, not restarted.
 */
export class OwnerRunner {
	readonly id: string;
	readonly #o: RunnerOptions;
	readonly #budgets: OwnerBudgets;
	readonly #live = new Map<
		string,
		{ controller: AbortController; done: Promise<void> }
	>();
	readonly #withheld: readonly string[];
	#closed = false;

	constructor(options: RunnerOptions) {
		this.#o = options;
		this.#budgets = { ...DEFAULT_BUDGETS, ...options.budgets };
		this.#withheld = withheldTools(options.devices ?? {});
		this.id = options.deps.ids.uuid();
	}

	async submit(
		text: string,
		source: OwnerTaskSource,
		conversation_id?: string,
	): Promise<SubmitResult> {
		const request = text.trim();
		if (request === "") return { ok: false, code: "empty" };
		if (request.length > MAX_TEXT) return { ok: false, code: "too_long" };
		if (this.#closed || this.#live.size >= MAX_LIVE_TASKS)
			return { ok: false, code: "busy" };
		const { deps } = this.#o;
		const task_id = await createTask(deps, {
			request,
			source,
			runner_id: this.id,
			...(conversation_id === undefined ? {} : { conversation_id }),
		});
		this.#start(task_id);
		return { ok: true, task_id };
	}

	hasRoom(): boolean {
		return !this.#closed && this.#live.size < MAX_LIVE_TASKS;
	}

	/** Starts a task already stored as this runner's (a standing task that fired). */
	adopt(task_id: string): void {
		if (!this.#closed && !this.#live.has(task_id)) this.#start(task_id);
	}

	/** Takes over the tasks no live runner holds. Called at start and now and then. */
	async resume(): Promise<number> {
		const ids = await adoptSilentTasks(this.#o.deps, this.id);
		for (const id of ids) if (!this.#live.has(id)) this.#start(id);
		return ids.length;
	}

	async stop(task_id: string): Promise<boolean> {
		// Control of the computer ends at once, before anything else.
		this.#o.registry.stopControl(task_id);
		const stopping = await requestStop(this.#o.deps, task_id);
		this.#live.get(task_id)?.controller.abort(new Halt("stop"));
		return stopping;
	}

	endControl(): void {
		for (const task_id of this.#live.keys())
			this.#o.registry.stopControl(task_id);
		this.#o.registry.endControl(undefined, "stopped");
	}
	control() {
		return this.#o.registry.control(this.#o.deps.clock.now());
	}

	/** Stops work without ending it: the next start resumes the tasks. */
	async close(): Promise<void> {
		this.#closed = true;
		const all = [...this.#live.values()];
		for (const task of all) task.controller.abort(new Halt("shutdown"));
		await Promise.all(all.map((task) => task.done));
		await releaseTasks(this.#o.deps, this.id).catch(() => undefined);
	}

	#start(task_id: string): void {
		const controller = new AbortController();
		const done = this.#run(task_id, controller)
			// A database that went away: the task stays live and is resumed later.
			.catch(() => undefined)
			.finally(() => this.#live.delete(task_id));
		this.#live.set(task_id, { controller, done });
	}

	async #run(task_id: string, controller: AbortController): Promise<void> {
		const { deps, registry } = this.#o;
		let beating = false;
		const timer = setInterval(() => {
			if (beating) return;
			beating = true;
			if (this.#o.devices?.computerKilled?.() === true)
				this.#o.registry.endControl(undefined, "killed");
			heartbeat(deps, task_id, this.id)
				.then((beat) => {
					if (beat !== "ok") controller.abort(new Halt(beat));
				})
				.catch(() => undefined)
				.finally(() => {
					beating = false;
				});
		}, this.#o.heartbeat_ms ?? 2000);
		try {
			// A question for control from before a restart: a yes to it would grant nothing.
			await closeOpenApprovals(deps, task_id, "restarted", CONTROL_ACTION);
			const host = this.#host(task_id, controller.signal);
			const root = await this.#root(host);
			const end = await runAgent(host, root);
			await this.#settle(task_id);
			await setTaskState(deps, task_id, end.state, {
				final_text: end.text,
				...(end.code === undefined ? {} : { error_code: end.code }),
			});
		} catch (error) {
			const reason: HaltReason =
				error instanceof Halt ? error.reason : "shutdown";
			if (reason === "stop") {
				await endLiveRuns(deps, task_id, "stopped", "stopped");
				await this.#settle(task_id);
				await setTaskState(deps, task_id, "stopped", { error_code: "stopped" });
			} else if (!(error instanceof Halt)) {
				await endLiveRuns(deps, task_id, "failed", "internal");
				await this.#settle(task_id);
				await setTaskState(deps, task_id, "failed", { error_code: "internal" });
			}
		} finally {
			clearInterval(timer);
			registry.forgetControl(task_id);
			await registry.auditEndedControl(deps).catch(() => undefined);
		}
	}

	/** Nothing of an ended task stays answerable. */
	async #settle(task_id: string): Promise<void> {
		await closeOpenApprovals(this.#o.deps, task_id, "task_ended");
		await withdrawQuestions(this.#o.deps, task_id);
	}

	async #root(host: TaskHost): Promise<RunRow> {
		const { deps } = this.#o;
		const found = (await listRuns(deps, host.task_id)).find(
			(run) => run.parentRunId === null,
		);
		if (found !== undefined) return found;
		const task = await getTask(deps, host.task_id);
		if (task === undefined) throw new Error("owner task is gone");
		const earlier = await conversationSoFar(deps, task.conversation_id, 6);
		// Code's counts since the owner last spoke; in the brief too, so a compaction keeps it.
		// It never throws: a count that cannot be read is one "unavailable" line.
		const changed = await changedSinceForOpening(deps, host.task_id);
		const { run } = await createRun(deps, {
			task_id: host.task_id,
			title: "The assistant",
			brief: `${task.request}\n\n${changedSinceText(changed.lines)}`,
			messages: [
				{
					role: "user",
					text: withClock(
						openingText(task.request, earlier, changed.lines),
						deps.clock.now(),
						deps.config.locale.timezone ?? null,
					),
				},
			],
		});
		return run;
	}

	#host(task_id: string, signal: AbortSignal): TaskHost {
		const { deps, llm, registry, cheap_llm = llm } = this.#o;
		const control: OwnerControl = {
			dispatch: (ref, assignments) => this.#dispatch(host, ref, assignments),
			ask: (ctx, question, wait, action) =>
				ask(host, ctx, question, wait, action),
			grantableTools: () => this.#grantable(),
			grantableSpecs: () =>
				registry
					.specs(this.#grantable())
					.map((spec) => ({ name: spec.name, description: spec.description })),
		};
		const host: TaskHost = {
			deps,
			llm,
			cheap_llm,
			registry,
			devices: this.#o.devices ?? {},
			budgets: this.#budgets,
			poll_ms: this.#o.poll_ms ?? 500,
			task_id,
			signal,
			control,
			asking_control: new Map(),
			checkpoints: new Map(),
			allowed: (run) => this.#allowed(run),
			system: (run) => this.#system(run),
		};
		return host;
	}

	/** What a specialist may hold: the owner registry, less the orchestrator's own tools. */
	#grantable(): string[] {
		return this.#o.registry
			.names()
			.filter(
				(name) =>
					!ORCHESTRATOR_TOOL_NAMES.includes(name) &&
					!this.#withheld.includes(name),
			);
	}

	async #allowed(run: RunRow): Promise<readonly string[]> {
		if (run.parentRunId === null)
			return ORCHESTRATOR_TOOL_NAMES.filter(
				(name) => !this.#withheld.includes(name),
			);
		const specialist = await getSpecialist(
			this.#o.deps,
			run.specialistId ?? "",
		);
		// Cut again at every use: a stored name that is not grantable now is dropped.
		const grantable = this.#grantable();
		return [
			...(specialist?.tools ?? []).filter((name) => grantable.includes(name)),
			ASK_OWNER,
		];
	}

	async #system(run: RunRow): Promise<string> {
		const { deps } = this.#o;
		const now = deps.clock.now();
		const timezone = deps.config.locale.timezone ?? null;
		const specialist =
			run.specialistId === null
				? undefined
				: await getSpecialist(deps, run.specialistId);
		if (specialist === undefined)
			return orchestratorSystem(
				this.#grantable().map((name) => ({ name })),
				now,
				timezone,
			);
		return specialistSystem(
			specialist,
			await attachedSkills(deps, this.#o.devices?.skills, specialist.skills),
			now,
			timezone,
		);
	}

	async #dispatch(
		host: TaskHost,
		ref: OwnerCallRef,
		assignments: readonly { specialist: string; brief: string }[],
	): Promise<OwnerToolResult> {
		const { deps } = this.#o;
		const found = await Promise.all(
			assignments.map((a) => findSpecialist(deps, a.specialist)),
		);
		const missing = assignments
			.filter((_, i) => found[i] === undefined)
			.map((a) => a.specialist);
		if (missing.length > 0)
			return {
				status: "refused",
				code: "unknown_specialist",
				data: { missing },
			};
		const before = await listRuns(deps, host.task_id);
		const again = before.some(
			(run) =>
				run.parentRunId === ref.run_id && run.parentToolCallId === ref.call_key,
		);
		if (!again && before.length + assignments.length > this.#budgets.task_runs)
			return { status: "refused", code: "agent_cap" };
		const runs: RunRow[] = [];
		for (const [index, assignment] of assignments.entries()) {
			const specialist = found[index];
			if (specialist === undefined) continue;
			const { run, created } = await createRun(deps, {
				task_id: host.task_id,
				title: specialist.name,
				brief: assignment.brief,
				messages: [
					{
						role: "user",
						text: withClock(
							assignment.brief,
							deps.clock.now(),
							deps.config.locale.timezone ?? null,
						),
					},
				],
				specialist_id: specialist.id,
				parent: {
					run_id: ref.run_id,
					tool_call_id: ref.call_key,
					index,
				},
			});
			if (created) await noteSpecialistUse(deps, specialist.id);
			runs.push(run);
		}
		const ends = await Promise.allSettled(
			runs.map((run) => runAgent(host, run)),
		);
		for (const end of ends) if (end.status === "rejected") throw end.reason;
		return {
			status: "ok",
			data: {
				results: runs.map((run, i) => {
					const end = ends[i];
					return {
						specialist: run.title,
						run_id: run.id,
						state: end?.status === "fulfilled" ? end.value.state : "failed",
						...(end?.status === "fulfilled" && end.value.code !== undefined
							? { code: end.value.code }
							: {}),
					};
				}),
			},
			untrusted: runs.map((run, i) => {
				const end = ends[i];
				return {
					source: "agent.report",
					id: run.title,
					text: end?.status === "fulfilled" ? end.value.text : "",
				};
			}),
		};
	}
}
