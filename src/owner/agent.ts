import { LlmError, type LlmMessage } from "../adapters/llm/port.js";
import { isApprovalExpired } from "../domain/approvals/states.js";
import { speakRequest } from "../domain/owner_agent/spoken.js";
import {
	getApproval,
	proposeApproval,
} from "../services/owner/agent_approvals.js";
import { recordEvent } from "../services/owner/agent_events.js";
import {
	askOwner,
	getQuestion,
	markDelivered,
	openQuestions,
	undeliveredAnswers,
} from "../services/owner/agent_questions.js";
import {
	addRunTime,
	appendStep,
	callWasStarted,
	currentSession,
	getRun,
	type RunRow,
	type SessionRow,
	saveSession,
	setRunState,
} from "../services/owner/agent_runs.js";
import { addTaskUse, getTask } from "../services/owner/agent_tasks.js";
import type { PreparedCall } from "../tools/owner/registry.js";
import { renderResult } from "../tools/owner/registry.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
} from "../tools/owner/types.js";
import { compactIfNeeded, plain } from "./compaction.js";
import { modelTurn } from "./model_turn.js";
import { pause, type RunEnd, type TaskHost, throwIfHalted } from "./types.js";

/**
 * One agent run: model turns and tool calls until it answers, a budget ends it, or the task
 * halts. The session is saved after every turn and every result, so a restart goes on from the
 * last one. A tool call is named by its turn and place (`t3.0`), never by the model's own id.
 */
export async function runAgent(host: TaskHost, start: RunRow): Promise<RunEnd> {
	const run = (await getRun(host.deps, start.id)) ?? start;
	if (run.finishedAt !== null)
		return { state: run.state as RunEnd["state"], text: run.resultText ?? "" };
	let end: RunEnd;
	try {
		end = await loop(host, run);
	} catch (error) {
		throwIfHalted(host.signal);
		end = {
			state: "failed",
			text: "",
			code: error instanceof LlmError ? `model_${error.kind}` : "internal",
		};
	}
	await setRunState(host.deps, run.id, end.state, {
		result_text: end.text,
		...(end.code === undefined ? {} : { error_code: end.code }),
	});
	return end;
}

async function loop(host: TaskHost, start: RunRow): Promise<RunEnd> {
	const { deps, budgets } = host;
	let run = start;
	let session = await currentSession(deps, run.id);
	if (session === undefined) return failed("no_session");
	let messages = session.messages as LlmMessage[];
	const save = (s: SessionRow, turn?: { run_id: string; tokens: number }) => {
		const stored = messages.map(plain);
		host.checkpoints.set(start.id, { session_id: s.id, messages: stored });
		return saveSession(deps, s.id, stored, turn === undefined ? {} : { turn });
	};
	let resumed = true;
	for (;;) {
		throwIfHalted(host.signal);
		for (const pending of pendingCalls(messages)) {
			const result = await callTool(host, run, pending, resumed);
			resumed = false;
			messages.push({
				role: "tool",
				tool_call_id: pending.call.id,
				name: pending.call.name,
				content: result.text,
				is_error: result.is_error,
			});
			await save(session);
		}
		resumed = false;

		const answers = await undeliveredAnswers(deps, run.id);
		if (answers.length > 0) {
			addUserText(
				messages,
				answers
					.map(
						(q) =>
							`The owner answered your question "${q.question}": ${q.answer}`,
					)
					.join("\n"),
			);
			await save(session);
			await markDelivered(
				deps,
				answers.map((q) => q.id),
			);
		}

		run = (await getRun(deps, run.id)) ?? run;
		const task = await getTask(deps, host.task_id);
		const over =
			run.turnCount >= budgets.run_turns
				? "run_turns"
				: run.tokens >= budgets.run_tokens
					? "run_tokens"
					: run.activeMs >= budgets.run_ms
						? "run_time"
						: (task?.turn_count ?? 0) >= budgets.task_turns
							? "task_turns"
							: (task?.input_tokens ?? 0) + (task?.output_tokens ?? 0) >=
									budgets.task_tokens
								? "task_tokens"
								: undefined;
		if (over !== undefined)
			return { state: "over_budget", text: lastText(messages), code: over };

		({ session, messages } = await compactIfNeeded(
			host,
			run,
			session,
			messages,
		));
		const allowed = await host.allowed(run);
		const began = performance.now();
		const turn = await modelTurn(host, {
			system: await host.system(run),
			messages,
			tools: host.registry.specs(allowed),
		});
		await addRunTime(deps, run.id, performance.now() - began);
		await addTaskUse(deps, host.task_id, turn);
		messages.push({
			role: "assistant",
			text: turn.text,
			tool_calls: turn.calls,
			...(turn.content === undefined ? {} : { provider_content: turn.content }),
		});
		await save(session, {
			run_id: run.id,
			tokens: turn.input_tokens + turn.output_tokens,
		});
		run = { ...run, turnCount: run.turnCount + 1 };
		await appendStep(deps, run, { kind: "model", text: turn.text });
		if (turn.calls.length > 0) continue;
		if ((await openQuestions(deps, run.id)).length > 0) {
			// It has nothing left to do but hear an answer.
			await waitForAnyAnswer(host, run);
			continue;
		}
		if ((await undeliveredAnswers(deps, run.id)).length > 0) continue;
		return turn.text.trim() === ""
			? failed("empty_answer")
			: { state: "done", text: turn.text };
	}
}

const failed = (code: string): RunEnd => ({ state: "failed", text: "", code });

const lastText = (messages: readonly LlmMessage[]): string =>
	messages.findLast((m) => m.role === "assistant" && m.text !== "")?.role ===
	"assistant"
		? (
				messages.findLast(
					(m) => m.role === "assistant" && m.text !== "",
				) as Extract<LlmMessage, { role: "assistant" }>
			).text
		: "";

function addUserText(messages: LlmMessage[], text: string): void {
	const last = messages.at(-1);
	if (last?.role === "user")
		messages[messages.length - 1] = {
			role: "user",
			text: `${last.text}\n\n${text}`,
		};
	else messages.push({ role: "user", text });
}

interface Pending {
	readonly call: { id: string; name: string; arguments: unknown };
	readonly index: number;
}

/** The last assistant turn's calls that have no result yet; results are stored in order. */
function pendingCalls(messages: readonly LlmMessage[]): Pending[] {
	const at = messages.findLastIndex((m) => m.role === "assistant");
	const last = messages[at];
	if (last?.role !== "assistant") return [];
	const answered = messages
		.slice(at + 1)
		.filter((m) => m.role === "tool").length;
	return last.tool_calls
		.map((call, index) => ({ call, index }))
		.slice(answered);
}

const INTERRUPTED: OwnerToolResult = {
	status: "error",
	code: "interrupted_may_have_run",
};

async function callTool(
	host: TaskHost,
	run: RunRow,
	pending: Pending,
	resumed: boolean,
): Promise<{ text: string; is_error: boolean }> {
	const { deps } = host;
	const call_key = `t${run.turnCount}.${pending.index}`;
	const prepared = host.registry.prepare(
		await host.allowed(run),
		pending.call.name,
		pending.call.arguments,
	);
	const cutOff = resumed && (await callWasStarted(deps, run.id, call_key));
	if (!cutOff)
		await appendStep(deps, run, {
			kind: "tool_call",
			tool_name: pending.call.name,
			tool_call_id: call_key,
			args: pending.call.arguments,
		});
	const began = performance.now();
	let waited = 0;
	const ctx: OwnerToolContext = {
		...host.devices,
		deps,
		task_id: host.task_id,
		run_id: run.id,
		call_key,
		signal: host.signal,
		control: host.control,
	};
	let result: OwnerToolResult;
	if (!prepared.ok) result = prepared.result;
	else if (prepared.call.gate === "approve") {
		const answer = await approval(host, run, call_key, prepared.call);
		waited = answer.waited_ms;
		result =
			answer.result ??
			(await host.registry.execute(ctx, prepared.call, answer.approval_id));
	} else if (cutOff && !prepared.call.repeatable) result = INTERRUPTED;
	else result = await host.registry.execute(ctx, prepared.call);
	throwIfHalted(host.signal);
	// Planning tools wait on other agents or the owner; that is not this run's work.
	if (!["dispatch", "ask_owner"].includes(pending.call.name))
		await addRunTime(deps, run.id, performance.now() - began - waited);
	await appendStep(deps, run, {
		kind: "tool_result",
		tool_name: pending.call.name,
		tool_call_id: call_key,
		result,
	});
	return { text: renderResult(result), is_error: result.status !== "ok" };
}

/** Waits for the owner's approval of exactly these bytes. No answer is never a yes. */
async function approval(
	host: TaskHost,
	run: RunRow,
	call_key: string,
	call: PreparedCall,
): Promise<{
	approval_id?: string;
	result?: OwnerToolResult;
	waited_ms: number;
}> {
	const { deps } = host;
	const proposed = await proposeApproval(deps, {
		task_id: host.task_id,
		run_id: run.id,
		tool_call_id: call_key,
		action: call.name,
		payload_text: call.payload_text,
		summary: call.summary,
	});
	if (!proposed.ok)
		return {
			result: { status: "refused", code: proposed.error.code },
			waited_ms: 0,
		};
	const { approval_id } = proposed.value;
	if (proposed.value.created) {
		await appendStep(deps, run, {
			kind: "approval",
			tool_name: call.name,
			tool_call_id: call_key,
			text: call.summary,
		});
		await recordEvent(deps.db, deps, {
			task_id: host.task_id,
			run_id: run.id,
			kind: "approval_requested",
			ref_id: approval_id,
			speak: speakRequest(run.title, call.summary, call.payload_text),
		});
	}
	const began = performance.now();
	const waited = () => performance.now() - began;
	await setRunState(deps, run.id, "waiting_approval");
	for (;;) {
		throwIfHalted(host.signal);
		const row = await getApproval(deps, approval_id);
		const expired =
			row === undefined ||
			row.state === "expired" ||
			isApprovalExpired(row.expires_at, deps.clock.now());
		if (row !== undefined && row.executed_at !== null) {
			await setRunState(deps, run.id, "running");
			return { result: INTERRUPTED, waited_ms: waited() };
		}
		if (expired || row.state !== "open") {
			await setRunState(deps, run.id, "running");
			if (!expired && row.state === "approved")
				return { approval_id, waited_ms: waited() };
			return {
				result: {
					status: "refused",
					code: expired ? "approval_expired" : "owner_refused",
				},
				waited_ms: waited(),
			};
		}
		await pause(host.poll_ms, host.signal);
	}
}

/** `ask_owner`: waits as long as it takes; the answer is text and approves nothing. */
export async function ask(
	host: TaskHost,
	ctx: OwnerToolContext,
	question: string,
	wait: boolean,
	action?: { tool: string; args: unknown },
): Promise<OwnerToolResult> {
	if (action !== undefined) return askAction(host, ctx, action);
	const { deps } = host;
	const checkpoint = host.checkpoints.get(ctx.run_id);
	const row = await askOwner(deps, {
		task_id: host.task_id,
		run_id: ctx.run_id,
		tool_call_id: ctx.call_key,
		question,
		wait,
		...(checkpoint === undefined ? {} : { checkpoint }),
	});
	if (!wait) return { status: "ok", data: { asked: true, answer_later: true } };
	if (row.state === "open")
		await setRunState(deps, ctx.run_id, "waiting_owner");
	for (;;) {
		throwIfHalted(host.signal);
		const now = await getQuestion(deps, row.id);
		if (now === undefined || now.state !== "open") {
			await setRunState(deps, ctx.run_id, "running");
			if (now?.state !== "answered")
				return { status: "refused", code: "question_withdrawn" };
			await markDelivered(deps, [row.id]);
			return { status: "ok", data: { owner_answer: now.answer } };
		}
		await pause(host.poll_ms, host.signal);
	}
}

/** A question about one exact step is that step's approval: yes carries out those bytes. */
async function askAction(
	host: TaskHost,
	ctx: OwnerToolContext,
	action: { tool: string; args: unknown },
): Promise<OwnerToolResult> {
	const run = await getRun(host.deps, ctx.run_id);
	if (run === undefined) return { status: "refused", code: "not_found" };
	const prepared = host.registry.prepare(
		await host.allowed(run),
		action.tool,
		action.args,
	);
	if (!prepared.ok) return prepared.result;
	if (prepared.call.gate !== "approve")
		return { status: "refused", code: "needs_no_approval" };
	const answer = await approval(host, run, ctx.call_key, prepared.call);
	return (
		answer.result ??
		host.registry.execute(ctx, prepared.call, answer.approval_id)
	);
}

async function waitForAnyAnswer(host: TaskHost, run: RunRow): Promise<void> {
	await setRunState(host.deps, run.id, "waiting_owner");
	for (;;) {
		throwIfHalted(host.signal);
		if (
			(await undeliveredAnswers(host.deps, run.id)).length > 0 ||
			(await openQuestions(host.deps, run.id)).length === 0
		)
			break;
		await pause(host.poll_ms, host.signal);
	}
	await setRunState(host.deps, run.id, "running");
}
