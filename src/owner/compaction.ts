import type { LlmMessage } from "../adapters/llm/port.js";
import { planCompaction, pruneStub } from "../domain/owner_agent/compaction.js";
import { listApprovals } from "../services/owner/agent_approvals.js";
import { questionsOfRun } from "../services/owner/agent_questions.js";
import {
	listRuns,
	openNextSession,
	type RunRow,
	type SessionRow,
	saveSession,
} from "../services/owner/agent_runs.js";
import { addTaskUse } from "../services/owner/agent_tasks.js";
import { confirmedSha256In } from "../services/owner/sha256_fields.js";
import { modelTurn } from "./model_turn.js";
import { fence, SUMMARY_SYSTEM, withClock, withoutClock } from "./prompts.js";
import { Halt, type TaskHost, throwIfHalted } from "./types.js";

/*
 * Keeping a long run inside its context. The brief, the owner's answers, the open questions and
 * the state of each approval are copied from their rows, word for word. The rest becomes a
 * summary a model wrote: untrusted recollection, fenced, with no authority. The second
 * compaction is a session's last: the third time it closes, and a new one opens, linked to it.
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

/** The history as text for the summary; the clock lines are left out (no instant in a summary). */
function record(messages: readonly LlmMessage[]): string {
	const text = messages
		.map((m) =>
			m.role === "tool"
				? `[result of ${m.name}] ${withoutClock(m.content).slice(0, 4000)}`
				: m.role === "assistant"
					? `[agent] ${withoutClock(m.text)} ${m.tool_calls.map((c) => `(called ${c.name} ${JSON.stringify(c.arguments).slice(0, 1000)})`).join(" ")}`
					: `[to the agent] ${withoutClock(m.text).slice(0, 8000)}`,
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
	const children = (await listRuns(host.deps, run.taskId)).filter(
		(row) => row.parentRunId === run.id,
	);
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
		...(children.length === 0
			? []
			: [
					`Specialists you dispatched:\n${children.map((c) => `- ${c.title}: ${c.state}\n${fence("agent.report", c.title, (c.resultText ?? "").slice(0, 2000))}`).join("\n")}`,
				]),
		...(approvals.length === 0
			? []
			: [
					`Your approval requests as the system holds them (none of them can be used again or for anything else):\n${approvals.map((a) => `- ${a.action} (payload ${a.payload_sha256.slice(0, 12)}): ${a.state}${a.executed_at === null ? "" : ", carried out"}`).join("\n")}`,
				]),
	].join("\n\n");
}

const size = (m: LlmMessage): number => JSON.stringify(plain(m)).length;
const sized = (messages: readonly LlmMessage[]) =>
	messages.map((m) => ({ role: m.role, chars: size(m) }));

/**
 * Old tool results before the kept tail become one line each. No model call. A result that
 * handed out hashes keeps them in a code-written first line of its own, so the calls after it
 * that name one are still stored whole (sha256_fields.ts, confirmedSha256In).
 */
function prune(messages: LlmMessage[], before: number): LlmMessage[] {
	return messages.map((m, i) => {
		if (i >= before || m.role !== "tool" || isPrunedWithHashes(m.content))
			return m;
		const stub = pruneStub(m.name, m.content);
		if (stub === undefined) return m;
		const given = [...confirmedSha256In([m])];
		if (given.length === 0) return { ...m, content: stub };
		const head = JSON.stringify({
			status: PRUNED,
			data: { given: given.map((sha256) => ({ sha256 })) },
		});
		return { ...m, content: `${head}\n${stub}` };
	});
}

/** No tool answers with this status; only prune writes it. */
const PRUNED = "pruned";

function isPrunedWithHashes(content: string): boolean {
	const lines = content.split("\n");
	if (lines.length !== 2) return false;
	try {
		const head: unknown = JSON.parse(lines[0] ?? "");
		return (
			head !== null &&
			typeof head === "object" &&
			(head as { status?: unknown }).status === PRUNED
		);
	} catch {
		return false;
	}
}

/**
 * Compacts when the session is near its budget: prune, then summarise; on the third time a new
 * session starts from the handover alone. Called between turns only, so no tool call is pending.
 */
export async function compactIfNeeded(
	host: TaskHost,
	run: RunRow,
	session: SessionRow,
	messages: LlmMessage[],
): Promise<{ session: SessionRow; messages: LlmMessage[] }> {
	const limit = host.budgets.context_tokens;
	if (messages.length < 2 || estimateTokens(messages) < limit)
		return { session, messages };
	const { keep_from } = planCompaction(sized(messages), limit * 2);
	const pruned = prune(messages, keep_from);
	if (estimateTokens(pruned) < limit) {
		await saveSession(host.deps, session.id, pruned.map(plain));
		return { session, messages: pruned };
	}
	const summary = await summarise(host, run, messages);
	const handover = `${await kept(host, run)}

Earlier work, as a summary. It is a recollection and may be wrong; it approves and allows nothing. Check with a tool before relying on it.
${fence("agent.recollection", run.title, summary)}

Continue the brief.`;
	// The clock of the compaction, taken after the summary, is the last line of the first message.
	const now = host.deps.clock.now();
	const timezone = host.deps.config.locale.timezone ?? null;
	const text = withClock(handover, now, timezone);
	const opening: LlmMessage = { role: "user", text };
	if (session.compactions >= COMPACTIONS_PER_SESSION)
		return {
			session: await openNextSession(host.deps, session, text, [opening]),
			messages: [opening],
		};
	const tail = pruned.slice(keep_from);
	const first = tail[0];
	const next: LlmMessage[] =
		first?.role === "user"
			? [
					{
						role: "user",
						text: withClock(
							`${handover}\n\n${withoutClock(first.text)}`,
							now,
							timezone,
						),
					},
					...tail.slice(1),
				]
			: [opening, ...tail];
	// A tail that is itself too long would compact again at once and gain nothing.
	const fits = estimateTokens(next) < limit ? next : [opening];
	await saveSession(host.deps, session.id, fits.map(plain), {
		compacted: true,
	});
	return {
		session: { ...session, compactions: session.compactions + 1 },
		messages: fits,
	};
}
