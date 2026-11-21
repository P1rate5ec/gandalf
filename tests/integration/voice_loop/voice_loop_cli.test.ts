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
import { endLine, type Hostile, hostile, sayLine } from "./hostile_server.js";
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
		[
			[
				"--base-url",
				"http://127.0.0.1:1",
				"--max-barge-in-report-p95-ms",
				"-5",
			],
		],
		// The old name of that flag is gone with the old name of the metric.
		[["--base-url", "http://127.0.0.1:1", "--max-barge-in-p95-ms", "500"]],
		[["--base-url", "http://127.0.0.1:1", "--min-samples", "0"]],
		[["--base-url", "http://127.0.0.1:1", "--min-samples", "1.5"]],
		[["--base-url", "http://127.0.0.1:1", "--repeat", "0"]],
		[["--base-url", "http://127.0.0.1:1", "--letter-z", "zet"]],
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
			"--min-samples",
			"1",
			"--out",
			out,
		]);
		expect(result.err).toBe("");
		expect(result.code).toBe(0);
		for (const name of [
			"plain_enquiry",
			"barge_in_long_answer",
			"barge_in_mid_stream",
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
		expect(result.out).toMatch(
			/\nverdict: PASS \(scripted model; latency not judged: scripted model\)\n/,
		);
		expect(result.out).toContain(
			"voice:loop: plan: 7 call(s) in 1 pass(es): 1 with no caller id, 6 each with a fictional caller id of its own; --withheld-limit 50, --calls-per-day-limit 500, --calls-per-number-limit 20 (each must match the brain's configuration)\n",
		);
		expect(result.out).toContain(
			"barge-ins 4: accepted 4; hang-ups mid-turn 1 of 1;",
		);
		// Two measures, kept apart: an idle report is one round trip (one step of the clock); a
		// report sent mid-stream waits for the end of the turn it cut (two). Neither is audio, and
		// with a scripted model neither is judged.
		expect(result.out).toContain(
			"NOT_JUDGED barge_in_report_idle_p95_ms: observed 10.0 over 2 sample(s), limit under 500 (not judged: scripted model)\n",
		);
		expect(result.out).toContain(
			"NOT_JUDGED barge_in_mid_stream_wait_p95_ms: observed 20.0 over 2 sample(s), limit under 500 (not judged: scripted model)\n",
		);
		expect(result.out).toMatch(/not the time for audio to stop/);
		expect(result.out).toContain(
			"digit errors 1, right first time 0, recovered 1, unrecovered 0",
		);
		expect(result.out).not.toContain(BRAIN_TOKEN);
		expect([...models.keys()]).toHaveLength(7);

		const text = await readFile(out, "utf8");
		expect(text).not.toContain(BRAIN_TOKEN);
		const file = JSON.parse(text);
		expect(file).toMatchObject({
			schema_version: 4,
			generated_at: "2026-11-21T10:00:00.000Z",
			model_kind: "scripted",
			calls: { total: 7, completed: 7, failed: 0 },
			barge_ins: { total: 4, outcomes: { accepted: 4 } },
			hangups: { total: 1, mid_turn: 1, not_mid_turn: 0 },
			min_samples: 1,
			read_backs: { checked: 1, digit_errors: 1, recovered: 1 },
			distortions: { total: 1, by_kind: { teen_ty: 1 }, skipped: 0 },
			contract_errors: { total: 0, by_reason: {} },
			verdict: { pass: true, model_kind: "scripted" },
			run: {
				seed: 4,
				report_via: "spoken",
				run_id: "t1",
				base_url: base,
				letter_z: "zee",
				repeat: 1,
			},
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
			file.run.scripts.map(
				(s: { name: string; outcome: string; caller_id: string }) => [
					s.name,
					s.outcome,
					s.caller_id,
				],
			),
		).toEqual([
			["plain_enquiry", "completed", "withheld"],
			["barge_in_long_answer", "completed", "numbered"],
			["barge_in_mid_stream", "completed", "numbered"],
			["phone_number_corrected", "completed", "numbered"],
			["silence", "completed", "numbered"],
			["dtmf_answer", "completed", "numbered"],
			["hangup_mid_turn", "completed", "numbered"],
		]);
		// No transcript in the file: a run against a real brain would hold what was said.
		expect(text).not.toContain("Ana Lima");
	});

	test("without --brain-model the run does not pass: exit 1, and the verdict line says the model was not declared", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--min-samples",
			"1",
			"--script",
			"plain_enquiry",
			"--script",
			"barge_in_long_answer",
		]);
		expect(code).toBe(1);
		expect(out).toMatch(/NOTE the brain's model was not declared/);
		expect(out).not.toContain(SCRIPTED_NOTICE);
		expect(out).toMatch(
			/FAIL {4}model_undeclared: observed 1, limit at most 0/,
		);
		// Nothing else failed: the declaration alone decides this run.
		expect(out.match(/^(FAIL|NO_DATA)/gm)).toEqual(["FAIL"]);
		expect(out).toMatch(
			/\nverdict: FAIL \(model not declared; not judged: barge_in_mid_stream_wait_p95_ms; not in the plan: read_backs_checked, hangups_made\)\n/,
		);
	});

	test("live, with the default minimum of 20 samples: one pass over the scripts is no_data and exits 1", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--brain-model",
			"live",
		]);
		expect(code).toBe(1);
		// One pass gives exactly twenty first-sentence samples, and two of each barge-in measure.
		expect(out).toContain(
			"PASS    first_say_p95_ms: observed 10.0 over 20 sample(s), limit under 1500\n",
		);
		expect(out).toMatch(
			/NO_DATA barge_in_report_idle_p95_ms: observed 10\.0 over 2 sample\(s\) \(fewer than the 20 required\)/,
		);
		expect(out.match(/^(FAIL|NO_DATA) +\w+/gm)).toEqual([
			"NO_DATA barge_in_report_idle_p95_ms",
		]);
		expect(out).toMatch(
			/\nverdict: FAIL \(live model, as declared; not judged: barge_in_mid_stream_wait_p95_ms\)\n/,
		);
	});

	test("--repeat plays the scripts again as new calls, with a new seed each round (VLR-20)", async () => {
		const { base } = await brain();
		dir = await mkdtemp(join(tmpdir(), "nick-voice-loop-"));
		const out = join(dir, "report.json");
		const result = await run([
			"--base-url",
			base,
			"--brain-model",
			"scripted",
			"--script",
			"barge_in_mid_stream",
			"--repeat",
			"3",
			"--min-samples",
			"3",
			"--out",
			out,
		]);
		expect(result.out).toContain("1 script(s) x 3 against");
		expect(result.code).toBe(0);
		const file = JSON.parse(await readFile(out, "utf8"));
		expect(file.calls).toEqual({
			total: 3,
			completed: 3,
			failed: 0,
			call_limited: 0,
			cut_short: 0,
		});
		expect(file.barge_ins).toEqual({ total: 6, outcomes: { accepted: 6 } });
		// The seed each call was played with: the run's seed (1 by default) plus the pass, less one.
		expect(file.run.seed).toBe(1);
		expect(file.run.scripts.map((s: { seed: number }) => s.seed)).toEqual([
			1, 2, 3,
		]);
		expect(
			file.run.scripts.map((s: { caller_id: string }) => s.caller_id),
		).toEqual(["numbered", "numbered", "numbered"]);
		expect(
			file.run.scripts.map((s: { round: number; call_id: string }) => s.round),
		).toEqual([1, 2, 3]);
		expect(
			new Set(file.run.scripts.map((s: { call_id: string }) => s.call_id)).size,
		).toBe(3);
	});

	test("a bar that does not hold exits 1 and names the check; a value equal to its limit does not hold", async () => {
		const { base } = await brain();
		const at = (limit: string) =>
			run([
				"--base-url",
				base,
				"--brain-model",
				"live",
				"--min-samples",
				"1",
				"--script",
				"barge_in_long_answer",
				"--max-first-say-p95-ms",
				limit,
			]);
		const equal = await at("10");
		expect(equal.code).toBe(1);
		expect(equal.out).toMatch(
			/FAIL {4}first_say_p95_ms: observed 10\.0 over 3 sample\(s\), limit under 10/,
		);
		// A subset with no read-back or hang-up: those totals are "0 of 0", named as not in the plan.
		expect(equal.out).toMatch(
			/\nverdict: FAIL \(live model, as declared; not judged: barge_in_mid_stream_wait_p95_ms; not in the plan: read_backs_checked, hangups_made\)\n/,
		);
	});

	test("a bar with nothing measured exits 1: a subset with no barge-in proves nothing about barge-ins", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--brain-model",
			"live",
			"--min-samples",
			"1",
			"--script",
			"plain_enquiry",
		]);
		expect(code).toBe(1);
		expect(out).toMatch(
			/NO_DATA barge_in_report_idle_p95_ms: observed nothing, limit under 500/,
		);
		expect(out.match(/^(FAIL|NO_DATA)/gm)).toEqual(["NO_DATA"]);
	});

	test("a median bar is applied when asked for", async () => {
		const { base } = await brain();
		const { code, out } = await run([
			"--base-url",
			base,
			"--brain-model",
			"live",
			"--min-samples",
			"1",
			"--max-first-say-p50-ms",
			"5",
			"--script",
			"barge_in_long_answer",
		]);
		expect(code).toBe(1);
		expect(out).toMatch(
			/FAIL {4}first_say_p50_ms: observed 10\.0 over 3 sample\(s\), limit under 5/,
		);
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
		expect(again.out).toMatch(
			/PASS {4}contract_errors: observed 0, limit at most 0/,
		);
		expect(again.out).toMatch(
			/FAIL {4}failed_calls: observed 1, limit at most 0/,
		);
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
			"--brain-model",
			"live",
			"--min-samples",
			"1",
		]);
		expect(out).toContain("reports by the next input");
		expect(out).toContain("barge-ins 2: accepted 2");
		// Carried reports have no round trip of their own to time: the idle bar is not judged in
		// this mode, and the script makes no mid-stream cut-in, so nothing here fails the run.
		expect(out).toContain(
			"NOT_JUDGED barge_in_report_idle_p95_ms: observed nothing, limit under 500 (not judged: reports carried inside the next input have no round trip of their own (--report-via input))\n",
		);
		expect(out.match(/^(FAIL|NO_DATA)/gm)).toBeNull();
		expect(code).toBe(0);
	});
});

describe("a brain that breaks the contract (a hostile server on loopback)", () => {
	// Shaped like a bearer token AND like a refusal code: if anything echoes it, it shows.
	const SENTINEL = "s3ntineltokenabcdef0123456789";
	let server: Hostile | undefined;
	afterEach(async () => {
		await server?.close();
		server = undefined;
	});

	async function against(
		override: Parameters<typeof hostile>[0],
		argv: string[] = [],
	) {
		server = await hostile(override);
		dir = await mkdtemp(join(tmpdir(), "nick-voice-loop-"));
		const out = join(dir, "report.json");
		const result = await run(
			[
				"--base-url",
				server.base,
				"--brain-model",
				"live",
				"--min-samples",
				"1",
				"--out",
				out,
				...argv,
			],
			{ [TOKEN_VARIABLE]: SENTINEL },
		);
		const file = await readFile(out, "utf8");
		return { ...result, file, json: JSON.parse(file), seen: server.seen };
	}

	test("every turn stream is cut before turn_end: no script passes, each is a contract error, exit 1", async () => {
		const run1 = await against((route, turn) =>
			route === "input" ? { lines: [sayLine(turn, "One.")] } : undefined,
		);
		expect(run1.code).toBe(1);
		expect(run1.out).toContain(
			"plain_enquiry: FAILED at step 1: BrainContractError: brain contract: missing_turn_end",
		);
		expect(run1.out).toMatch(/contract errors 7: missing_turn_end 7/);
		expect(run1.out).toMatch(
			/FAIL {4}contract_errors: observed 7, limit at most 0/,
		);
		expect(run1.out).toMatch(
			/\nverdict: FAIL \(live model, as declared; not judged: barge_in_mid_stream_wait_p95_ms\)\n/,
		);
		expect(run1.json.calls).toEqual({
			total: 7,
			completed: 0,
			failed: 7,
			call_limited: 0,
			cut_short: 0,
		});
		// Each failed call was still ended.
		expect(run1.seen.filter((r) => r.endsWith("/end"))).toHaveLength(7);
	});

	test.each([
		[
			"a turn_end for another turn, then more",
			(turn: number) => [
				sayLine(turn, "One."),
				endLine(turn + 40),
				sayLine(turn, "Two."),
			],
		],
		[
			"a refusal of a report that was never carried",
			(turn: number) => [
				{ type: "spoken_report_refused", code: "unknown_turn" },
				sayLine(turn, "One."),
				endLine(turn),
			],
		],
	])(
		"every turn stream holds %s: unexpected_event, exit 1",
		async (_name, lines) => {
			const result = await against(
				(route, turn) =>
					route === "input" ? { lines: lines(turn) } : undefined,
				["--script", "plain_enquiry"],
			);
			expect(result.code).toBe(1);
			expect(result.out).toMatch(/contract errors 1: unexpected_event 1/);
			expect(result.out).toContain("verdict: FAIL");
		},
	);

	test("a 401 whose body carries the token as its code: the token is in no output, and the code is named unknown_code", async () => {
		const result = await against(
			(route) =>
				route === "calls"
					? { status: 401, json: { code: SENTINEL } }
					: undefined,
			["--script", "plain_enquiry"],
		);
		expect(result.code).toBe(1);
		expect(result.out).toContain(
			"plain_enquiry: FAILED before the first step: BrainContractError: brain contract: unexpected_status (401 unknown_code)",
		);
		expect(result.json.run.scripts[0].failure.message).toBe(
			"brain contract: unexpected_status (401 unknown_code)",
		);
		for (const text of [result.out, result.err, result.file])
			expect(text).not.toContain(SENTINEL);
	});

	test("an error line that carries the token as its code: the token is in no output, and the code is named unknown_code", async () => {
		const result = await against(
			(route, turn) =>
				route === "input"
					? {
							lines: [sayLine(turn, "One."), { type: "error", code: SENTINEL }],
						}
					: undefined,
			["--script", "plain_enquiry"],
		);
		expect(result.code).toBe(1);
		expect(result.out).toContain(
			"plain_enquiry: FAILED at step 1: BrainStreamFailed: the brain ended the turn with an error line (unknown_code)",
		);
		expect(result.json.run.scripts[0].failure.message).toBe(
			"the brain ended the turn with an error line (unknown_code)",
		);
		for (const text of [result.out, result.err, result.file])
			expect(text).not.toContain(SENTINEL);
	});

	test("the token echoed in a refusal at the readiness check (BLOCKED) is not printed either", async () => {
		server = await hostile((route) =>
			route === "readyz"
				? { status: 401, json: { code: SENTINEL } }
				: undefined,
		);
		const result = await run(["--base-url", server.base], {
			[TOKEN_VARIABLE]: SENTINEL,
		});
		expect(result.code).toBe(3);
		expect(result.err).toMatch(/^voice:loop BLOCKED: /);
		expect(`${result.out}${result.err}`).not.toContain(SENTINEL);
	});

	test("a brain that answers every input with one unrelated sentence: the dictated number is never read back, so the run does not pass", async () => {
		const result = await against(
			() => undefined,
			[
				"--script",
				"phone_number_corrected",
				"--script",
				"barge_in_long_answer",
			],
		);
		expect(result.out).toContain("phone_number_corrected: completed");
		expect(result.out).toMatch(
			/FAIL {4}read_backs_unrecovered: observed 1, limit at most 0/,
		);
		expect(result.code).toBe(1);
	});
});
