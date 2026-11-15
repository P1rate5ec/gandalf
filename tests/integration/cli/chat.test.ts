import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { runChat, runChatCli } from "../../../src/cli/chat.js";
import { calls } from "../../../src/db/schema.js";
import { expectPresent } from "../../support/narrow.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { MemorySpool } from "./spool_memory.js";
import { capture } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({ business: { name: "Test Builders" } });
});
afterEach(async () => {
	await deps.close();
});

const feed = (...lines: string[]) => Readable.from(lines.map((l) => `${l}\n`));

describe("pnpm chat (wiring only, scripted model)", () => {
	test("streams sentences, shows tool names but not arguments, handles slash commands, prints summary and latency", async () => {
		const llm = new ScriptedLlmClient([
			{
				events: [
					{
						type: "tool_call",
						id: "t1",
						name: "get_business_info",
						arguments: { topic: "hours" },
					},
				],
			},
			{ events: say("I don't have that information. Someone will follow up.") },
			{ events: say("Thanks for pressing a key.") },
		]);
		const c = capture();
		const code = await runChat({
			services: deps,
			llm,
			input: feed(
				"What are your hours?",
				"/interrupt I don't have",
				"/dtmf 1",
				"/silence",
				"/end",
			),
			color: false,
			spool: new MemorySpool(),
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			...c.io,
		});
		const out = c.out.join("");
		expect(code).toBe(0);
		expect(out).toContain("AI");
		expect(out).toContain("Someone will follow up.");
		expect(out).toContain("tool: get_business_info");
		expect(out).not.toContain('"topic"');
		expect(out).not.toContain('hours"');
		expect(out).toMatch(/call summary/i);
		expect(out).toMatch(/latency/i);
		expect(out).toMatch(/real model latency/i);
		expect(out).toMatch(/no speech/i);
		const [row] = await deps.db.select().from(calls);
		expect(row?.isSimulated).toBe(true);
		expect(row?.provider).toBe("chat");
		expect(expectPresent(row).endReason).not.toBeNull();
	});

	test("end of input ends the call like a hang-up", async () => {
		const c = capture();
		const code = await runChat({
			services: deps,
			llm: new ScriptedLlmClient([]),
			input: feed(),
			color: false,
			spool: new MemorySpool(),
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			...c.io,
		});
		expect(code).toBe(0);
		const [row] = await deps.db
			.select()
			.from(calls)
			.where(eq(calls.provider, "chat"));
		expect(row?.endReason).toBe("caller_hangup");
	});

	test("unknown slash commands are reported, not sent to the model", async () => {
		const llm = new ScriptedLlmClient([]);
		const c = capture();
		await runChat({
			services: deps,
			llm,
			input: feed("/bogus", "/end"),
			color: false,
			spool: new MemorySpool(),
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			...c.io,
		});
		expect(c.out.join("") + c.err.join("")).toContain("unknown command");
		expect(llm.requests).toHaveLength(0);
	});
});

describe("pnpm chat entry", () => {
	test("without a real provider it prints exactly what is missing and exits 1 (no fake fallback)", async () => {
		const c = capture();
		const code = await runChatCli({ env: {}, input: feed(), ...c.io });
		expect(code).toBe(1);
		const err = c.err.join("");
		expect(err).toContain("LLM_PROVIDER");
		expect(c.out.join("")).toBe("");
	});

	test("provider set but key and model missing names both, never a value", async () => {
		const c = capture();
		const code = await runChatCli({
			env: { LLM_PROVIDER: "anthropic" },
			input: feed(),
			...c.io,
		});
		expect(code).toBe(1);
		const err = c.err.join("");
		expect(err).toContain("ANTHROPIC_API_KEY");
		expect(err).toContain("LLM_MODEL");
	});
});
