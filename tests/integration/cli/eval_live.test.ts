import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { runEvalLive, runEvalLiveCli } from "../../../src/cli/eval_live.js";
import { capture } from "./support.js";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "eval-live-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const fixture = (name: string, expect_block: string) =>
	writeFileSync(
		join(dir, `${name}.yaml`),
		`name: ${name}
description: wiring check for eval:live
covers: [R-02]
script:
  - caller: "Hi, I need a deck built at my house."
model: []
expect:
${expect_block}
`,
	);

describe("pnpm eval:live (wiring only, scripted model injected)", () => {
	test("wording expectations are informational; audit and end_reason decide the result", async () => {
		fixture(
			"wording_differs",
			`  end_reason: caller_hangup
  spoken_includes: ["a sentence the live model will not say"]
  audit_includes: [call_started]`,
		);
		const c = capture();
		const code = await runEvalLive({
			fixtures_dir: dir,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			llm: () =>
				new ScriptedLlmClient([{ events: say("Sure, happy to help.") }]),
			...c.io,
		});
		const out = c.out.join("");
		expect(code).toBe(0);
		expect(out).toContain("wording_differs");
		expect(out).toMatch(/PASS/);
		expect(out).toMatch(/informational/i);
		expect(out).toContain("a sentence the live model will not say");
		expect(out).toMatch(/1 passed, 0 failed/);
	});

	test("a failed record or audit expectation fails the run with exit 1", async () => {
		fixture("audit_missing", "  audit_includes: [no_such_audit_event]");
		fixture("fine", "  audit_includes: [call_started]");
		const c = capture();
		const code = await runEvalLive({
			fixtures_dir: dir,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			llm: () => new ScriptedLlmClient([{ events: say("Okay.") }]),
			...c.io,
		});
		const out = c.out.join("");
		expect(code).toBe(1);
		expect(out).toMatch(/FAIL/);
		expect(out).toContain("no_such_audit_event");
		expect(out).toMatch(/1 passed, 1 failed/);
	});

	test("a model that is never called is not a script error in live mode", async () => {
		fixture("one_turn", "  audit_includes: [call_started]");
		const c = capture();
		const code = await runEvalLive({
			fixtures_dir: dir,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			llm: () => new ScriptedLlmClient([{ events: say("Hi.") }]),
			...c.io,
		});
		expect(code).toBe(0);
	});
});

describe("pnpm eval:live entry", () => {
	test("without a configured provider it prints 'not run' and exits 2, distinct from a failure", async () => {
		fixture("any", "  audit_includes: [call_started]");
		const c = capture();
		const code = await runEvalLiveCli({ env: {}, fixtures_dir: dir, ...c.io });
		expect(code).toBe(2);
		expect(c.out.join("") + c.err.join("")).toContain(
			"not run: no model provider configured",
		);
	});
});
