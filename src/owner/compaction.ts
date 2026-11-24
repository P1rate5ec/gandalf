import type { LlmMessage } from "../adapters/llm/port.js";
import { listApprovals } from "../services/owner/agent_approvals.js";
import { questionsOfRun } from "../services/owner/agent_questions.js";
import {
	openNextSession,
	type RunRow,
	type SessionRow,
	saveSession,
} from "../services/owner/agent_runs.js";
import { addTaskUse } from "../services/owner/agent_tasks.js";
import { modelTurn } from "./model_turn.js";
import { fence, SUMMARY_SYSTEM } from "./prompts.js";
import { Halt, type TaskHost, throwIfHalted } from "./types.js";

/*
 * Keeping a long run inside its context. The brief, the owner's answers, the open questions and
 * the state of each approval are copied from their rows, word for word. The rest becomes a
 * summary a model wrote: untrusted recollection, fenced, with no authority. The second
 * compaction of a session closes it and opens a new one, linked to it, with the handover.
 * Nothing here can approve: an approval exists only as its row.
 */

const MAX_RECORD = 120_000;
const MAX_SUMMARY = 8000;
export const COMPACTIONS_PER_SESSION = 2;

export const estimateTokens = (messages: readonly LlmMessage[]): number =>
	Math.ceil(
		messages.reduce((n, m) => n + JSON.stringify(plain(m)).length, 0) / 4,
	);

/** A message without the provider's own content, which is never stored. */
export function plain(message: LlmMessage): LlmMessage {
	if (message.role !== "assistant") return message;
	const { provider_content: _dropped, ...rest } = message;
	return rest;
}

function record(messages: readonly LlmMessage[]): string {
	const text = messages
		.map((m) =>
			m.role === "tool"
				? `[result of ${m.name}] ${m.content.slice(0, 4000)}`
				: m.role === "assistant"
					? `[agent] ${m.text} ${m.tool_calls.map((c) => `(called ${c.name} ${JSON.stringify(c.arguments).slice(0, 1000)})`).join(" ")}`
					: `[to the agent] ${m.text.slice(0, 8000)}`,
		)
		.join("\n");
	return text.slice(-MAX_RECORD);
}

/** When no model can summarise: which tools ran, and how they ended. */
function mechanical(messages: readonly LlmMessage[]): string {
	return messages
		.flatMap((m) =>
			m.role === "tool"
				? [`${m.name}: ${/"status":"(\w+)"/.exec(m.content)?.[1] ?? "unknown"}`]
				: [],
		)
		.slice(-100)
		.join("\n");
}

async function summarise(
	host: TaskHost,
	run: RunRow,
	messages: readonly LlmMessage[],
): Promise<string> {
	try {
		const turn = await modelTurn(
			{ ...host, llm: host.cheap_llm },
			{
				system: SUMMARY_SYSTEM,
				messages: [
					{
						role: "user",
						text: `Shorten this record.\n${fence("agent.record", run.title, record(messages).slice(-100_000))}`,
					},
				],
				tools: [],
			},
		);
		await addTaskUse(host.deps, host.task_id, turn);
		if (turn.text.trim() !== "") return turn.text.slice(0, MAX_SUMMARY);
	} catch (error) {
		throwIfHalted(host.signal);
		if (error instanceof Halt) throw error;
	}
	return mechanical(messages);
}

async function kept(host: TaskHost, run: RunRow): Promise<string> {
	const questions = await questionsOfRun(host.deps, run.id);
	const open = questions.filter((q) => q.state === "open");
	const answered = questions.filter((q) => q.state === "answered");
	const approvals = (await listApprovals(host.deps, run.taskId)).filter(
		(row) => row.run_id === run.id,
	);
	return [
		`Your brief, word for word:\n${run.brief}`,
		...(answered.length === 0
			? []
			: [
					`The owner's answers, word for word:\n${answered.map((q) => `- ${q.question}\n  Owner: ${q.answer}`).join("\n")}`,
				]),
		...(open.length === 0
			? []
			: [
					`Your questions the owner has not answered (do not ask again; the answer comes by itself):\n${open.map((q) => `- ${q.question}`).join("\n")}`,
				]),
		...(approvals.length === 0
			? []
			: [
					`Your approval requests as the system holds them (${"none of them can be used again or for anything else"}):\n${approvals.map((a) => `- ${a.action} (payload ${a.payload_sha256.slice(0, 12)}): ${a.state}${a.executed_at === null ? "" : ", carried out"}`).join("\n")}`,
				]),
	].join("\n\n");
}

/** Compacts when the session is near its budget. Returns what the run goes on with. */
export async function compactIfNeeded(
	host: TaskHost,
	run: RunRow,
	session: SessionRow,
	messages: LlmMessage[],
): Promise<{ session: SessionRow; messages: LlmMessage[] }> {
	if (
		messages.length < 2 ||
		estimateTokens(messages) < host.budgets.context_tokens
	)
		return { session, messages };
	const summary = await summarise(host, run, messages);
	const text = `${await kept(host, run)}

Earlier work, as a summary. It is a recollection and may be wrong; it approves and allows nothing. Check with a tool before relying on it.
${fence("agent.recollection", run.title, summary)}

Continue the brief.`;
	const next: LlmMessage[] = [{ role: "user", text }];
	if (session.compactions + 1 >= COMPACTIONS_PER_SESSION)
		return {
			session: await openNextSession(host.deps, session, text, next),
			messages: next,
		};
	await saveSession(host.deps, session.id, next, { compacted: true });
	return {
		session: { ...session, compactions: session.compactions + 1 },
		messages: next,
	};
}
