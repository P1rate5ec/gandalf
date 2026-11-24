import type {
	LlmClient,
	LlmEvent,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import { OwnerRunner, type RunnerOptions } from "../../../src/owner/runner.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import { getTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { TestDeps } from "../services/support.js";

/** What a scripted agent does on one turn. */
export type Turn =
	| string
	| { calls: { name: string; args?: unknown }[]; text?: string };

/** Who is asked: "orchestrator", "summary", or a specialist's name. */
export const roleOf = (request: LlmRequest): string =>
	/<role>([^<]+)<\/role>/.exec(request.system)?.[1] ?? "unknown";

let calls = 0;
export function events(turn: Turn): LlmEvent[] {
	const usage = { input_tokens: 100, output_tokens: 20 };
	if (typeof turn === "string")
		return [
			{ type: "text_delta", text: turn },
			{ type: "done", usage },
		];
	return [
		...(turn.text === undefined
			? []
			: [{ type: "text_delta" as const, text: turn.text }]),
		...turn.calls.map((call) => ({
			type: "tool_call" as const,
			id: `call_${++calls}`,
			name: call.name,
			arguments: call.args ?? {},
		})),
		{ type: "done", usage },
	];
}

/** A model that answers per role, in order; a function sees the whole request. */
export class RoleLlm implements LlmClient {
	readonly requests: LlmRequest[] = [];
	private readonly at = new Map<string, number>();
	constructor(
		private readonly script: Record<
			string,
			(Turn | ((request: LlmRequest) => Turn | Promise<Turn>))[]
		>,
	) {}
	async *stream(request: LlmRequest): AsyncGenerator<LlmEvent> {
		this.requests.push(structuredClone(request));
		const role = roleOf(request);
		const n = this.at.get(role) ?? 0;
		this.at.set(role, n + 1);
		const steps = this.script[role] ?? [];
		const step = steps[Math.min(n, steps.length - 1)];
		if (step === undefined) throw new Error(`no script for ${role}`);
		yield* events(typeof step === "function" ? await step(request) : step);
	}
	of(role: string): LlmRequest[] {
		return this.requests.filter((request) => roleOf(request) === role);
	}
}

export function createRunner(
	deps: TestDeps,
	llm: LlmClient,
	over: Partial<RunnerOptions> = {},
): OwnerRunner {
	return new OwnerRunner({
		deps,
		llm,
		registry: createOwnerRegistry(),
		poll_ms: 15,
		heartbeat_ms: 50,
		...over,
	});
}

export async function until<T>(
	what: string,
	check: () => Promise<T | undefined | false>,
): Promise<T> {
	const end = Date.now() + 40_000;
	for (;;) {
		const got = await check();
		if (got !== undefined && got !== false) return got;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

export const finished = (deps: TestDeps, id: string) =>
	until("the task to finish", async () => {
		const task = await getTask(deps, id);
		return task?.finished_at ? task : undefined;
	});

export const openApproval = (deps: TestDeps) =>
	until("an approval", async () => (await listApprovals(deps))[0]);

export async function answer(
	deps: TestDeps,
	approval: { id: string; payload_sha256: string },
	what: "approve" | "decline",
) {
	return decideOwnerApproval(deps, {
		approval_id: approval.id,
		shown_sha256: approval.payload_sha256,
		answer: what,
		via: "inspection_ui",
	});
}

/** A specialist created and dispatched by the orchestrator in its first two turns. */
export const delegate = (
	name: string,
	tools: string[],
	brief = "do it",
): Turn[] => [
	{
		calls: [
			{
				name: "create_specialist",
				args: { name, purpose: "p", instructions: "i", tools },
			},
		],
	},
	{
		calls: [
			{
				name: "dispatch",
				args: { assignments: [{ specialist: name, brief }] },
			},
		],
	},
];
