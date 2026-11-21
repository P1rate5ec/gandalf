// `pnpm voice:loop` and the brain's call limits (review VLR-14), against a REAL brain app.
//
// The brain counts calls over a rolling 24 hours (src/config/business.ts, `limits`):
// - `max_withheld_calls_per_day` (default 50): calls with no usable caller id;
// - `max_calls_per_day` (default 500): calls with one;
// - `max_calls_per_number_per_day` (default 20): calls from one number.
// A call over a limit is answered by code alone. Before this, every harness call withheld its
// number, so the run the runbook prescribes (70 calls) could not pass at the defaults and failed
// under the wrong names. Here: the runbook's own command, read from the runbook, passes at the
// DEFAULT limits, twice in a row; and a limit exhausted on purpose is named as its own check.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import { CALL_LIMIT_INTRO } from "../../../src/voice_loop/call_limit.js";
import { fictionalCallerId } from "../../../src/voice_loop/run_plan.js";
import {
	notHolding,
	type RunBrain,
	runBrain,
	runbookCommand,
	runCli,
} from "./cli_run.js";

/** A hang guard only: seventy calls against the embedded database take a while. */
const LONG = 240_000;

let brain: RunBrain | undefined;
let dir: string | undefined;
afterEach(async () => {
	await brain?.close();
	brain = undefined;
	if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

async function outFile(): Promise<string> {
	dir = await mkdtemp(join(tmpdir(), "nick-voice-loop-"));
	return join(dir, "report.json");
}

describe("the runbook's command against a brain at DEFAULT limits", () => {
	test("the command in the runbook is the prescribed one", async () => {
		expect(await runbookCommand("http://127.0.0.1:4300")).toEqual([
			"--base-url",
			"http://127.0.0.1:4300",
			"--brain-model",
			"live",
			"--repeat",
			"10",
		]);
	});

	test(
		"it passes: 70 calls, 10 with no caller id and 60 each with a number of its own; no limit is reached; and a second run the same day passes too",
		async () => {
			brain = await runBrain({ passes: 20 });
			const out = await outFile();
			const first = await runCli([
				...(await runbookCommand(brain.base)),
				"--out",
				out,
			]);
			expect(first.err).toBe("");
			expect(notHolding(first.out)).toEqual([]);
			expect(first.code).toBe(0);
			expect(first.out).toContain(
				"voice:loop: plan: 70 call(s) in 10 pass(es): 10 with no caller id, 60 each with a fictional caller id of its own; --withheld-limit 50, --calls-per-day-limit 500, --calls-per-number-limit 20 (each must match the brain's configuration)\nvoice:loop: plan: to reach their point the scripts must send at least 190 caller turn(s), check 10 read-back(s), make 40 barge-in(s) and 10 mid-turn hang-up(s)\n",
			);
			// VLR-21: every script reached its point, and the totals the plan asks for were reached.
			for (const line of [
				"PASS    scripts_cut_short: observed 0, limit at most 0\n",
				"PASS    read_backs_checked: observed 10, limit at least 10\n",
				"PASS    barge_ins_made: observed 40, limit at least 40\n",
				"PASS    hangups_made: observed 10, limit at least 10\n",
			])
				expect(first.out).toContain(line);
			expect(first.out).toMatch(
				/\nPASS {4}caller_turns_sent: observed \d+, limit at least 190\n/,
			);
			expect(first.out).toMatch(
				/\nverdict: PASS \(live model, as declared; not judged: barge_in_mid_stream_wait_p95_ms\)\n/,
			);
			const file = JSON.parse(await readFile(out, "utf8"));
			expect(file.calls).toEqual({
				total: 70,
				completed: 70,
				failed: 0,
				call_limited: 0,
				cut_short: 0,
			});
			expect(file.run.plan).toEqual({ calls: 70, withheld: 10, numbered: 60 });
			// VLR-15: ten passes reach the minimum of twenty samples for every bar.
			expect(file.min_samples).toBe(20);
			expect(file.metrics.barge_in_report_idle_ms.count).toBe(20);
			expect(file.metrics.barge_in_mid_stream_wait_ms.count).toBe(20);
			expect(file.metrics.client_first_say_ms.count).toBeGreaterThanOrEqual(20);
			expect(file.barge_ins).toEqual({ total: 40, outcomes: { accepted: 40 } });
			expect(file.read_backs).toMatchObject({
				checked: 10,
				recovered: 10,
				unrecovered: 0,
			});
			expect(file.hangups).toEqual({
				total: 10,
				mid_turn: 10,
				not_mid_turn: 0,
			});

			// What the brain stored: the counts each default limit is measured against.
			const stored = await brain.stored();
			expect(stored).toHaveLength(70);
			const withheld = stored.filter((call) => call.from === null);
			expect(withheld).toHaveLength(10); // against max_withheld_calls_per_day 50
			expect(withheld.every((c) => c.id.startsWith("plain_enquiry:"))).toBe(
				true,
			);
			const numbers = stored.flatMap((c) => (c.from === null ? [] : [c.from]));
			expect(numbers).toHaveLength(60); // against max_calls_per_day 500
			expect(new Set(numbers).size).toBe(60); // each once: max_calls_per_number_per_day 20
			expect([...numbers].sort()).toEqual(
				Array.from({ length: 60 }, (_, i) => fictionalCallerId(i)).sort(),
			);
			expect(await brain.audits()).not.toContain("spend_cap_reached");

			// The same day again, with the mid-stream wait judged: 20 withheld, 120 with a number,
			// each number twice. Still under every default limit.
			const second = await runCli(
				[...(await runbookCommand(brain.base)), "--judge-mid-stream-wait"],
				"t2",
			);
			expect(notHolding(second.out)).toEqual([]);
			expect(second.code).toBe(0);
			expect(second.out).toMatch(
				/PASS {4}barge_in_mid_stream_wait_p95_ms: observed 20\.0 over 20 sample\(s\), limit under 500\n/,
			);
			expect(second.out).toMatch(
				/\nverdict: PASS \(live model, as declared\)\n/,
			);
			const after = await brain.stored();
			expect(after.filter((call) => call.from === null)).toHaveLength(20);
			expect(await brain.audits()).not.toContain("spend_cap_reached");
		},
		LONG,
	);

	test(
		"--report-via input, ten passes: the idle bar is not judged (a carried report has no round trip) and the mid-stream wait has its twenty samples (VLR-15)",
		async () => {
			brain = await runBrain({ passes: 10 });
			const { code, out } = await runCli([
				...(await runbookCommand(brain.base)),
				"--report-via",
				"input",
				"--judge-mid-stream-wait",
			]);
			expect(notHolding(out)).toEqual([]);
			expect(code).toBe(0);
			expect(out).toContain(
				"NOT_JUDGED barge_in_report_idle_p95_ms: observed nothing, limit under 500 (not judged: reports carried inside the next input have no round trip of their own (--report-via input))\n",
			);
			expect(out).toMatch(
				/PASS {4}barge_in_mid_stream_wait_p95_ms: observed 20\.0 over 20 sample\(s\), limit under 500\n/,
			);
			expect(out).toMatch(
				/\nverdict: PASS \(live model, as declared; not judged: barge_in_report_idle_p95_ms\)\n/,
			);
		},
		LONG,
	);
});

describe("a limit exhausted on purpose", () => {
	test("the harness's copy of the call-limit sentence is the brain's own line", () => {
		expect(CALL_LIMIT_INTRO).toBe(LINES.spend_cap_intro);
	});

	test(
		"the withheld limit: the capped call is not played and is named brain_call_limit_reached, never an unrecovered read-back or a hang-up that was not mid-turn",
		async () => {
			brain = await runBrain({
				limits: { max_withheld_calls_per_day: 2 },
				passes: 3,
			});
			const out = await outFile();
			const { code, out: text } = await runCli([
				"--base-url",
				brain.base,
				"--brain-model",
				"live",
				"--min-samples",
				"1",
				"--repeat",
				"3",
				"--script",
				"plain_enquiry",
				"--script",
				"barge_in_long_answer",
				"--script",
				"phone_number_corrected",
				"--script",
				"hangup_mid_turn",
				"--out",
				out,
			]);
			expect(code).toBe(1);
			expect(notHolding(text)).toEqual([["FAIL", "brain_call_limit_reached"]]);
			expect(text).toContain(
				"FAIL    brain_call_limit_reached: observed 1, limit at most 0\n",
			);
			expect(text).toContain(
				"voice:loop: plain_enquiry: NOT PLAYED: the brain answered on its call-limit path (brain_call_limit_reached)\n",
			);
			expect(text).toMatch(
				/NOTE brain_call_limit_reached: 1 call\(s\) were answered on the brain's call-limit path/,
			);
			const file = JSON.parse(await readFile(out, "utf8"));
			expect(file.calls).toEqual({
				total: 12,
				completed: 11,
				failed: 0,
				call_limited: 1,
				cut_short: 0,
			});
			expect(
				file.run.scripts
					.filter((s: { outcome: string }) => s.outcome === "call_limited")
					.map((s: { name: string; round: number; steps_played: number }) => [
						s.name,
						s.round,
						s.steps_played,
					]),
			).toEqual([["plain_enquiry", 3, 0]]);
			expect(file.read_backs).toMatchObject({ checked: 3, unrecovered: 0 });
			expect(file.hangups).toEqual({ total: 3, mid_turn: 3, not_mid_turn: 0 });
			// It was the brain's cap, and the brain says so in its own audit trail.
			expect(
				(await brain.audits()).filter((a) => a === "spend_cap_reached"),
			).toHaveLength(1);
		},
		LONG,
	);

	test(
		"the shared daily limit for calls with a number: the dictation and hang-up scripts are not played, and neither is reported as its own failure",
		async () => {
			brain = await runBrain({ limits: { max_calls_per_day: 1 }, passes: 2 });
			const { code, out } = await runCli([
				"--base-url",
				brain.base,
				"--brain-model",
				"scripted",
				"--repeat",
				"2",
				"--script",
				"phone_number_corrected",
				"--script",
				"hangup_mid_turn",
			]);
			expect(code).toBe(1);
			expect(notHolding(out)).toEqual([["FAIL", "brain_call_limit_reached"]]);
			expect(out).toContain(
				"FAIL    brain_call_limit_reached: observed 3, limit at most 0\n",
			);
			expect(out).toContain(
				"PASS    read_backs_unrecovered: observed 0, limit at most 0\n",
			);
			expect(out).toContain(
				"PASS    hangups_not_mid_turn: observed 0, limit at most 0\n",
			);
			expect(out).toContain(
				"calls 4 (completed 1, failed 0, not played: call limit reached 3)",
			);
		},
		LONG,
	);
});

describe("the plan is checked before anything is sent (exit 2)", () => {
	// Nothing listens at this address: a run that got past the plan would be BLOCKED (3).
	const NOWHERE = ["--base-url", "http://127.0.0.1:1", "--brain-model", "live"];

	test("more calls with no caller id than --withheld-limit (default 50) is refused, with the counts", async () => {
		const { code, err, out } = await runCli([...NOWHERE, "--repeat", "51"]);
		expect(code).toBe(2);
		expect(out).toBe("");
		expect(err).toContain(
			"voice:loop: the plan makes 357 call(s), 51 of them with no caller id: over --withheld-limit 50 (the brain's max_withheld_calls_per_day). Nothing was run. Lower --repeat, or pass --allow-over-limit knowingly\n",
		);
		expect(err).toContain("usage:");
	});

	test("exactly the limit is allowed; one more is not", async () => {
		expect((await runCli([...NOWHERE, "--repeat", "50"])).code).toBe(3);
		const one = ["--script", "plain_enquiry", "--withheld-limit", "2"];
		expect((await runCli([...NOWHERE, ...one, "--repeat", "2"])).code).toBe(3);
		expect((await runCli([...NOWHERE, ...one, "--repeat", "3"])).code).toBe(2);
	});

	test("--allow-over-limit overrides the refusal", async () => {
		const { code, err } = await runCli([
			...NOWHERE,
			"--repeat",
			"51",
			"--allow-over-limit",
		]);
		expect(code).toBe(3);
		expect(err).toMatch(/^voice:loop BLOCKED: /);
	});

	test("scripts that carry a number are not counted against the withheld limit", async () => {
		const { code } = await runCli([
			...NOWHERE,
			"--script",
			"silence",
			"--repeat",
			"51",
		]);
		expect(code).toBe(3);
	});

	test("more calls with a number than there are fictional numbers (2000) is refused, and --allow-over-limit does not change that", async () => {
		const many = [...NOWHERE, "--script", "silence", "--repeat", "2001"];
		for (const argv of [many, [...many, "--allow-over-limit"]]) {
			const { code, err } = await runCli(argv);
			expect(code).toBe(2);
			expect(err).toContain(
				"voice:loop: the plan makes 2001 call(s) with a caller id; one run has 2000 distinct numbers\n",
			);
		}
		// 2000 calls with a number is also over --calls-per-day-limit 500: raised to let it through.
		expect(
			(
				await runCli([
					...NOWHERE,
					"--script",
					"silence",
					"--repeat",
					"2000",
					"--calls-per-day-limit",
					"2000",
				])
			).code,
		).toBe(3);
	});

	test.each([
		[["--withheld-limit", "0"]],
		[["--withheld-limit", "1.5"]],
		[["--caller-id-base", "2025550100"]],
		[["--caller-id-base", "+0125550100"]],
		[["--caller-id-base", "+1202555"]],
		// Its ids would grow a digit within the run.
		[["--caller-id-base", "+99999999", "--script", "silence", "--repeat", "2"]],
		[["--max-barge-in-report-p95-ms", "500"]],
		[["--max-barge-in-report-idle-p95-ms", "-1"]],
		[["--max-barge-in-mid-stream-wait-p95-ms", "soon"]],
	])("%j", async (extra) => {
		const { code, err, out } = await runCli([...NOWHERE, ...extra]);
		expect(code).toBe(2);
		expect(err).toContain("usage:");
		expect(out).toBe("");
	});

	test("a bad --caller-id-base is never echoed", async () => {
		const { err } = await runCli([...NOWHERE, "--caller-id-base", "+1-secret"]);
		expect(err).not.toContain("secret");
	});
});

describe("caller ids on the wire", () => {
	test(
		"--caller-id-base: the calls with a number count up from it through the fictional pool, in play order; the withheld script still sends none",
		async () => {
			brain = await runBrain({ passes: 2 });
			const { code, out } = await runCli([
				"--base-url",
				brain.base,
				"--brain-model",
				"scripted",
				"--repeat",
				"2",
				"--script",
				"silence",
				"--script",
				"plain_enquiry",
				"--script",
				"hangup_mid_turn",
				"--caller-id-base",
				"+12125550198",
			]);
			expect(code).toBe(0);
			expect(out).toContain(
				"voice:loop: plan: 6 call(s) in 2 pass(es): 2 with no caller id, 4 each with a caller id of its own counting up from --caller-id-base; --withheld-limit 50, --calls-per-day-limit 500, --calls-per-number-limit 20 (each must match the brain's configuration)\n",
			);
			const stored = await brain.stored();
			expect(
				Object.fromEntries(stored.map((call) => [call.id, call.from])),
			).toEqual({
				"silence:t1:1": "+12125550198",
				"plain_enquiry:t1:1": null,
				"hangup_mid_turn:t1:1": "+12125550199",
				// The block ends at 0199: counting wraps to the next allowed area code (VLR-23).
				"silence:t1:2": "+12135550100",
				"plain_enquiry:t1:2": null,
				"hangup_mid_turn:t1:2": "+12135550101",
			});
		},
		LONG,
	);
});

describe("what is judged, through the command (VLR-16, VLR-17)", () => {
	const SCRIPTS = [
		"--script",
		"barge_in_long_answer",
		"--script",
		"barge_in_mid_stream",
	];

	test(
		"scripted: the latency bars are printed and not judged, so one pass with the default minimum passes on its counts; limits no machine could meet change nothing",
		async () => {
			brain = await runBrain();
			const { code, out } = await runCli([
				"--base-url",
				brain.base,
				"--brain-model",
				"scripted",
				"--max-first-say-p95-ms",
				"0",
				"--max-first-say-p50-ms",
				"0",
				"--max-barge-in-report-idle-p95-ms",
				"0",
				"--max-barge-in-mid-stream-wait-p95-ms",
				"0",
				"--judge-mid-stream-wait",
			]);
			expect(code).toBe(0);
			expect(notHolding(out)).toEqual([]);
			expect(
				[
					...out.matchAll(
						/^NOT_JUDGED ([a-z0-9_]+): .*\(not judged: scripted model\)$/gm,
					),
				].map((m) => m[1]),
			).toEqual([
				"first_say_p95_ms",
				"first_say_p50_ms",
				"barge_in_report_idle_p95_ms",
				"barge_in_mid_stream_wait_p95_ms",
			]);
			expect(out).toMatch(
				/\nverdict: PASS \(scripted model; latency not judged: scripted model\)\n/,
			);
		},
		LONG,
	);

	test(
		"live: the same limits fail the run on the first-sentence and idle bars; the mid-stream wait is judged only with --judge-mid-stream-wait",
		async () => {
			brain = await runBrain();
			const args = [
				"--base-url",
				brain.base,
				"--brain-model",
				"live",
				"--min-samples",
				"2",
				...SCRIPTS,
			];
			// The stepping clock: an idle report is 10 ms, a mid-stream wait 20 ms; "under" is strict.
			const idle = await runCli(
				[...args, "--max-barge-in-report-idle-p95-ms", "10"],
				"a",
			);
			expect(idle.code).toBe(1);
			expect(notHolding(idle.out)).toEqual([
				["FAIL", "barge_in_report_idle_p95_ms"],
			]);
			const midArgs = [...args, "--max-barge-in-mid-stream-wait-p95-ms", "20"];
			const unjudged = await runCli(midArgs, "b");
			expect(unjudged.code).toBe(0);
			expect(unjudged.out).toContain(
				"NOT_JUDGED barge_in_mid_stream_wait_p95_ms: observed 20.0 over 2 sample(s), limit under 20 (not judged: expected over its limit until the brain's interrupted-turn fix (BR-1); --judge-mid-stream-wait judges it)\n",
			);
			const judged = await runCli([...midArgs, "--judge-mid-stream-wait"], "c");
			expect(judged.code).toBe(1);
			expect(notHolding(judged.out)).toEqual([
				["FAIL", "barge_in_mid_stream_wait_p95_ms"],
			]);
			const roomy = await runCli(
				[
					...args,
					"--max-barge-in-mid-stream-wait-p95-ms",
					"21",
					"--judge-mid-stream-wait",
				],
				"d",
			);
			expect(roomy.code).toBe(0);
			expect(roomy.out).toContain(
				"PASS    barge_in_mid_stream_wait_p95_ms: observed 20.0 over 2 sample(s), limit under 21\n",
			);
		},
		LONG,
	);
});
