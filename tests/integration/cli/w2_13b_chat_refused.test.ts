// Task 13b Part H (from Task 8's review): the developer chat shows a refused report. An
// interrupt text that is not a prefix of what the AI said is refused by noteSpoken; the
// chat prints the refusal code on one line instead of ignoring it.
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { runChat } from "../../../src/cli/chat.js";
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
const NOT_SAID = "Zorbo never heard this";

describe("pnpm chat shows a refused spoken report (Task 13b Part H)", () => {
	test("an interrupt that is not a prefix prints not_a_prefix on one line", async () => {
		const llm = new ScriptedLlmClient([]);
		const c = capture();
		const code = await runChat({
			services: deps,
			llm,
			input: feed(`/interrupt ${NOT_SAID}`, "/end"),
			color: false,
			spool: new MemorySpool(),
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			...c.io,
		});
		expect(code).toBe(0);
		const out = c.out.join("");
		// The greeting was spoken, so there was a turn to report on.
		expect(out).toContain(
			"AI: You're speaking with an automated AI assistant.",
		);
		const lines = (out + c.err.join(""))
			.split("\n")
			.filter((line) => line.includes("not_a_prefix"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).not.toContain(NOT_SAID);
		expect(lines[0]).not.toContain("Zorbo");
		expect(llm.requests).toHaveLength(0);
	});
});
