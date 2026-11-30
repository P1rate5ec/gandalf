// The owner agent's clock and reasoning replay. The clock is appended once to each owner-side text
// message when that message enters the history (the opening request, an owner answer, a
// specialist's brief, the handover after compaction), and stored; never added per request. Inside
// a tool loop the history only grows, so the adapter's prefix digest still matches and the
// captured reasoning of the turn is sent back (anthropic_body.ts buildMessages, ME-7).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type BuiltBody,
	buildBody,
	PROVIDER,
} from "../../../src/adapters/llm/anthropic_body.js";
import { capabilitiesOf } from "../../../src/adapters/llm/anthropic_models.js";
import type {
	LlmClient,
	LlmEvent,
	LlmMessage,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import type { SkillStore } from "../../../src/adapters/skills/port.js";
import { ownerAgentSkills } from "../../../src/db/schema_owner_agent.js";
import { clockLine } from "../../../src/owner/prompts.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { attachedSkills } from "../../../src/services/owner/agent_skills.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";
import {
	createRunner,
	delegate,
	finished,
	RoleLlm,
	roleOf,
	type Turn,
} from "./support.js";

let deps: TestDeps;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	deps = await createTestDeps();
	runner = undefined;
});
afterEach(async () => {
	await runner?.close();
	await deps.close();
});

const clock = () => clockLine(START, deps.config.locale.timezone ?? null);
/** Any clock line, whatever instant it names. */
const ANY_CLOCK = /It is \S+ \(UTC\)\. The business time zone is /;

async function runTask(llm: LlmClient, over = {}): Promise<void> {
	runner = createRunner(deps, llm, over);
	const submitted = await runner.submit("find the contact ab", "terminal");
	if (!submitted.ok) throw new Error("not submitted");
	await finished(deps, submitted.task_id);
}

const firstText = (request: LlmRequest): string => {
	const first = request.messages[0];
	return first?.role === "user" ? first.text : "";
};

/**
 * Consecutive requests of one role. In `twoLoops` every turn but the last calls a tool, so each
 * pair is inside one tool loop with no new owner text between.
 */
function loopPairs(
	requests: readonly LlmRequest[],
): [LlmRequest, LlmRequest][] {
	return requests.slice(1).map((next, i) => [requests[i] as LlmRequest, next]);
}

/** An orchestrator that dispatches a specialist which runs two tool calls before it reports. */
const twoLoops = () =>
	new RoleLlm({
		orchestrator: [...delegate("finder", ["search_contacts"]), "Done."],
		finder: [
			{ calls: [{ name: "search_contacts", args: { query: "ab" } }] },
			{ calls: [{ name: "search_contacts", args: { query: "cd" } }] },
			"Found nothing.",
		],
	});

describe("1. reasoning replays across a tool loop", () => {
	/**
	 * The owner path, through the real request builder: each request is built as the Anthropic
	 * adapter builds it, and the first response carries a thinking block and a tool_use, captured
	 * with that request's prefix exactly as anthropic.ts does.
	 */
	class ReplayLlm implements LlmClient {
		readonly built: BuiltBody[] = [];
		readonly warnings: Record<string, unknown>[] = [];
		private n = 0;
		async *stream(request: LlmRequest): AsyncGenerator<LlmEvent> {
			const built = buildBody(
				{
					model: "claude-opus-5-5",
					effort: "high",
					capabilities: capabilitiesOf("claude-opus-5-5").capabilities,
					logger: { warn: (fields) => this.warnings.push(fields) },
				},
				request,
				false,
			);
			this.built.push(built);
			const usage = { input_tokens: 100, output_tokens: 20 };
			if (++this.n > 1) {
				yield { type: "text_delta", text: "No specialists yet." };
				yield { type: "done", usage };
				return;
			}
			const id = "toolu_replay_1";
			yield { type: "tool_call", id, name: "list_specialists", arguments: {} };
			yield {
				type: "done",
				usage,
				content: {
					provider: PROVIDER,
					data: {
						blocks: [
							{ type: "thinking", thinking: "look first", signature: "sig" },
							{ type: "tool_use", id, name: "list_specialists", input: {} },
						],
						prefix: built.prefix,
					},
				},
			};
		}
	}

	test("request 2 sends the thinking block back, first in the assistant message", async () => {
		const llm = new ReplayLlm();
		await runTask(llm);
		expect(llm.built.length).toBe(2);
		const second = llm.built[1] as BuiltBody;
		const messages = second.body.messages as {
			role: string;
			content: { type: string }[];
		}[];
		const assistant = messages.find((m) => m.role === "assistant");
		expect(assistant?.content[0]?.type).toBe("thinking");
		expect(second.reasoning).toBe(1);
		expect(llm.warnings).toEqual([]);
	});
});

describe("2. the clock reaches the model", () => {
	test("every orchestrator and specialist request carries the clock in its opening message", async () => {
		const llm = twoLoops();
		await runTask(llm);
		const orchestrator = llm.of("orchestrator");
		const finder = llm.of("finder");
		expect(orchestrator.length).toBe(3);
		expect(finder.length).toBe(3);
		for (const request of [...orchestrator, ...finder]) {
			expect(request.messages[0]?.role).toBe("user");
			expect(firstText(request)).toContain(clock());
		}
		// The brief itself is still there, word for word.
		expect(firstText(finder[0] as LlmRequest)).toContain("do it");
		expect(firstText(orchestrator[0] as LlmRequest)).toContain(
			"find the contact ab",
		);
	});

	test("the summary request has no clock; the request after compaction does", async () => {
		const long: Turn = {
			text: "thinking ".repeat(500),
			calls: [{ name: "list_specialists" }],
		};
		let n = 0;
		const llm = new RoleLlm({
			orchestrator: [() => (++n < 5 ? long : "Done.")],
			summary: ["They listed specialists."],
		});
		await runTask(llm, { budgets: { context_tokens: 2000 } });
		const all = llm.requests;
		const firstSummary = all.findIndex((r) => roleOf(r) === "summary");
		expect(firstSummary).toBeGreaterThan(0);
		for (const request of llm.of("summary"))
			expect(JSON.stringify(request)).not.toMatch(ANY_CLOCK);
		const after = all
			.slice(firstSummary + 1)
			.filter((r) => roleOf(r) === "orchestrator");
		expect(after.length).toBeGreaterThan(0);
		for (const request of after) {
			expect(request.messages[0]?.role).toBe("user");
			expect(firstText(request)).toContain(clock());
		}
	});
});

describe("3 and 4. inside a tool loop the history only grows", () => {
	test("request N+1 starts with exactly request N's messages", async () => {
		const llm = twoLoops();
		await runTask(llm);
		for (const role of ["orchestrator", "finder"]) {
			const pairs = loopPairs(llm.of(role));
			expect(pairs.length).toBe(2);
			for (const [prev, next] of pairs)
				expect(next.messages.slice(0, prev.messages.length)).toEqual(
					prev.messages,
				);
		}
	});

	test("the last message of a request in a tool loop is the tool result, not a clock message", async () => {
		const llm = twoLoops();
		await runTask(llm);
		for (const role of ["orchestrator", "finder"]) {
			const requests = llm.of(role);
			for (const request of requests.slice(1))
				expect(request.messages.at(-1)?.role).toBe("tool");
			for (const request of requests)
				for (const message of request.messages as LlmMessage[])
					if (message.role === "user")
						expect(message.text.trim()).not.toBe(clock());
		}
	});
});

describe("5. skills come in the specialist's own order", () => {
	const skill = (name: string) => ({
		id: crypto.randomUUID(),
		name,
		source: "local",
		description: name,
		contentSha256: `sha-${name}`,
		findings: [],
		state: "approved",
		createdAt: START,
		decidedAt: START,
	});
	const store: SkillStore = {
		catalogues: [],
		quarantine: async () => "unused",
		read: async (sha) => [{ path: "SKILL.md", text: `text of ${sha}` }],
	};

	test("the order of the hashes given, whatever order the rows come back in", async () => {
		// Inserted alpha, then beta: a plain select returns them in that order.
		await deps.db
			.insert(ownerAgentSkills)
			.values([skill("alpha"), skill("beta")]);
		const names = async (hashes: string[]) =>
			(await attachedSkills(deps, store, hashes)).map((s) => s.name);
		expect(await names(["sha-beta", "sha-alpha"])).toEqual(["beta", "alpha"]);
		expect(await names(["sha-alpha", "sha-beta"])).toEqual(["alpha", "beta"]);
		// Each request asks again; the order holds every time.
		for (let i = 0; i < 3; i++)
			expect(await names(["sha-beta", "sha-alpha"])).toEqual(["beta", "alpha"]);
	});
});
