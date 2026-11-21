// `pnpm voice:loop` (src/cli/voice_loop.ts) in process: usage errors (2), BLOCKED (3), a full
// run of every harness script against a REAL brain app with the scripted model (0), a failed
// threshold (1), and that the bearer token is in no output. Latency comes from an injected
// stepping clock, so the figures and the verdicts are exact on any machine.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import {
	runVoiceLoopCli,
	TOKEN_VARIABLE,
	type VoiceLoopContext,
} from "../../../src/cli/voice_loop.js";
import { SCRIPTED_NOTICE } from "../../../src/voice_loop/latency_report.js";
import { capture } from "../cli/support.js";
import {
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
} from "../http/brain_support.js";
import { createTestDeps } from "../services/support.js";
import { JUDGE_STEPS, modelSource } from "./scripted_brain.js";
import { CA, listenOn } from "./support.js";

let fx: BrainFixture | undefined;
let dir: string | undefined;
afterEach(async () => {
	await fx?.close();
	fx = undefined;
	if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

/** A brain that answers every harness script: the model is chosen by the provider call id. */
async function brain(overrides: Parameters<BrainFixture["build"]>[0] = {}) {
	const models = modelSource();
	fx = await createBrainFixture({
		llm: models.source,
		services: await createTestDeps(CA),
	});
	const app = fx.build({
		reply_judge: new ScriptedReplyJudge(JUDGE_STEPS),
		...overrides,
	});
	return { base: await listenOn(app), models: models.models };
}

async function run(
	argv: string[],
	env: Record<string, string | undefined> = { [TOKEN_VARIABLE]: BRAIN_TOKEN },
) {
	const cap = capture();
	let now = 0;
	const ctx: VoiceLoopContext = {
		argv,
		env,
		...cap.io,
		now: () => new Date("2026-11-21T10:00:00.000Z"),
		monotonic_ms: () => (now += 10),
		run_id: "t1",
	};
	const code = await runVoiceLoopCli(ctx);
	return { code, out: cap.out.join(""), err: cap.err.join("") };
}

describe("usage (exit 2)", () => {
	test.each([
		[["--nope"]],
		[["--base-url", "http://127.0.0.1:1", "--seed", "x"]],
		[["--base-url", "http://127.0.0.1:1", "--seed", "-1"]],
		[["--base-url", "http://127.0.0.1:1", "--script", "no_such_script"]],
		[["--base-url", "http://127.0.0.1:1", "--brain-model", "magic"]],
		[["--base-url", "http://127.0.0.1:1", "--report-via", "pigeon"]],
		[["--base-url", "http://127.0.0.1:1", "--max-first-say-p95-ms", "fast"]],
		[["--base-url", "http://127.0.0.1:1", "--max-barge-in-p95-ms", "-5"]],
		[["--base-url", "http://127.0.0.1:1", "--timeout-ms", "0"]],
		[["--base-url", "http://example.com"]],
		[["--base-url", "https://user:pw@example.com"]],
		[["--base-url", "https://example.com/path"]],
		[["--base-url", "not a url"]],
		[["--base-url", "http://127.0.0.1:1", "extra"]],
	])("%j", async (argv) => {
		const { code, err, out } = await run(argv);
		expect(code).toBe(2);
		expect(err).toMatch(/^voice:loop: /);
		expect(err).toContain("usage:");
		expect(out).toBe("");
	});

	test("--help prints the usage and exits 0; --list names the scripts", async () => {
		const help = await run(["--help"], {});
		expect(help.code).toBe(0);
		expect(help.out).toContain("usage:");
		const list = await run(["--list"], {});
		expect(list.code).toBe(0);
		expect(list.out).toMatch(/plain_enquiry .*\n.*barge_in_long_answer/);
	});

	test("a bad --base-url is never echoed (it may hold a credential)", async () => {
		const { err } = await run([
			"--base-url",
			"https://user:hunter2@example.com",
		]);
		expect(err).not.toContain("hunter2");
	});
});

describe("BLOCKED (exit 3): nothing was measured", () => {
	test("no --base-url", async () => {
		const { code, err } = await run([]);
		expect(code).toBe(3);
		expect(err).toMatch(/^voice:loop BLOCKED: .*--base-url/);
	});

	test("the token variable unset or blank: it is named, and no request is made", async () => {
		for (const env of [{}, { [TOKEN_VARIABLE]: "  " }]) {
			const { code, err } = await run(
				["--base-url", "http://127.0.0.1:1"],
				env,
			);
			expect(code).toBe(3);
			expect(err).toMatch(/^voice:loop BLOCKED: /);
			expect(err).toContain(TOKEN_VARIABLE);
		}
		expect(TOKEN_VARIABLE).toBe("BRAIN_API_TOKEN");
	});

	test("nothing listens at the URL", async () => {
		const { base } = await brain();
		await fx?.close();
		fx = undefined;
		const { code, err } = await run(["--base-url", base]);
		expect(code).toBe(3);
		expect(err).toMatch(/^voice:loop BLOCKED: the brain did not answer/);
	});

	test("the brain refuses the token", async () => {
		const { base } = await brain();
		const { code, err } = await run(["--base-url", base], {
			[TOKEN_VARIABLE]: "a-wrong-token-0123456789",
		});
		expect(code).toBe(3);
		expect(err).toMatch(/^voice:loop BLOCKED: the brain refused the token/);
		expect(err).not.toContain("a-wrong-token");
	});

	test("the brain is not ready (no model configured)", async () => {
		const { base } = await brain({ llm: undefined });
		const { code, err } = await run(["--base-url", base]);
		expect(code).toBe(3);
		expect(err).toMatch(
			/^voice:loop BLOCKED: the brain is not ready \(database ok, model not configured\)/,
		);
	});
});

describe("a run against a real brain app with the scripted model", () => {
	test("every script completes; exit 0; the table and the JSON say what was observed and that the model was scripted", async () => {
		const { base, models } = await brain();
		dir = await mkdtemp(join(tmpdir(), "nick-voice-loop-"));
		const out = join(dir, "nested", "report.json");
		const result = await run([
			"--base-url",
			base,
			"--brain-model",
			"scripted",
			"--seed",
			"4",
			"--out",
			out,
		]);
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		for (const name of [
			"plain_enquiry",
			"barge_in_long_answer",
			"phone_number_corrected",
			"silence",
			"dtmf_answer",
			"hangup_mid_turn",
		])
			expect(result.out).toMatch(
				new RegExp(`\\nvoice:loop: ${name}: completed \\(end: `),
			);
		expect(result.out).toContain(
			"voice:loop: silence: completed (end: assistant_hangup",
		);
		expect(result.out).toContain(`NOTE ${SCRIPTED_NOTICE}`);
		expect(result.out).toContain("verdict: PASS");
		expect(result.out).toContain("barge-ins 1: accepted 1");
		expect(result.out).toContain(
			"digit errors 1, right first time 0, recovered 1, unrecovered 0",
		);
		expect(result.out).not.toContain(BRAIN_TOKEN);
		expect([...models.keys()]).toHaveLength(6);

		const text = await readFile(out, "utf8");
		expect(text).not.toContain(BRAIN_TOKEN);
		const file = JSON.parse(text);
		expect(file).toMatchObject({
			schema_version: 1,
			generated_at: "2026-11-21T10:00:00.000Z",
			model_kind: "scripted",
			calls: { total: 6, completed: 6, failed: 0 },
			barge_ins: { total: 1, outcomes: { accepted: 1 } },
			read_backs: { checked: 1, digit_errors: 1, recovered: 1 },
			distortions: { total: 1, by_kind: { teen_ty: 1 } },
			contract_errors: { total: 0, by_reason: {} },
			verdict: { pass: true },
			run: { seed: 4, report_via: "spoken", run_id: "t1", base_url: base },
		});
		expect(file.notices).toContain(SCRIPTED_NOTICE);
		// The stepping clock: request to first sentence is one step on every turn.
		expect(file.metrics.client_first_say_ms).toMatchObject({
			p50: 10,
			p95: 10,
			max: 10,
		});
		expect(file.metrics.brain_first_sentence_ms.count).toBeGreaterThan(5);
		expect(
			file.run.scripts.map((s: { name: string; outcome: string }) => [
				s.name,
				s.outcome,
			]),
		).toEqual([
			["plain_enquiry", "completed"],
			["barge_in_long_answer", "completed"],
			["phone_number_corrected", "completed"],
			["silence", "completed"],
			["dtmf_answer", "completed"],
			["hangup_mid_turn", "completed"],
		]);
		// No transcript in the file: a run against a real brain would hold what was said.
		expect(text).not.toContain("Ana Lima");
	});

	test("without --brain-model the report says the model was not declared", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--script",
			"plain_enquiry",
			"--script",
			"barge_in_long_answer",
		]);
		expect(code).toBe(0);
		expect(out).toMatch(/NOTE the brain's model was not declared/);
		expect(out).not.toContain(SCRIPTED_NOTICE);
	});

	test("a bar that does not hold exits 1 and names the check", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--brain-model",
			"scripted",
			"--max-first-say-p95-ms",
			"9",
		]);
		expect(code).toBe(1);
		expect(out).toMatch(/FAIL {4}first_say_p95_ms: observed 10\.0, limit 9/);
		expect(out).toContain("verdict: FAIL");
	});

	test("a bar with nothing measured exits 1: a subset with no barge-in proves nothing about barge-ins", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--script",
			"plain_enquiry",
		]);
		expect(code).toBe(1);
		expect(out).toMatch(/NO_DATA barge_in_p95_ms: observed nothing/);
	});

	test("a median bar is applied when asked for", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--max-first-say-p50-ms",
			"5",
			"--script",
			"barge_in_long_answer",
		]);
		expect(code).toBe(1);
		expect(out).toMatch(/FAIL {4}first_say_p50_ms: observed 10\.0, limit 5/);
	});

	test("a script that fails is reported with where and why, the rest still run, and the exit is 1", async () => {
		const { base } = await brain();
		const first = await run(["--base-url", base, "--script", "plain_enquiry"]);
		expect(first.out).toContain("plain_enquiry: completed");
		// The same run id again: the brain resumes the ended call, which is not this run's call.
		const again = await run([
			"--base-url",
			base,
			"--script",
			"plain_enquiry",
			"--script",
			"barge_in_long_answer",
		]);
		expect(again.code).toBe(1);
		expect(again.out).toMatch(
			/voice:loop: plain_enquiry: FAILED before the first step: CallResumed: the brain already knew this provider call id/,
		);
		expect(again.out).toContain("barge_in_long_answer: completed");
		expect(again.out).toMatch(/PASS {4}contract_errors: observed 0, limit 0/);
		expect(again.out).toMatch(/FAIL {4}failed_calls: observed 1, limit 0/);
	});

	test("--report-via input carries each report inside the next input", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--report-via",
			"input",
			"--script",
			"barge_in_long_answer",
			"--max-barge-in-p95-ms",
			"500",
		]);
		expect(out).toContain("barge-ins 1: accepted 1");
		// Carried reports have no separate round trip to time, so the barge-in bar has no data.
		expect(out).toMatch(/NO_DATA barge_in_p95_ms/);
		expect(code).toBe(1);
	});
});
