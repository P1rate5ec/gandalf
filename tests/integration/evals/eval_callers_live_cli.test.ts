/**
 * `pnpm eval:callers --live` end to end, with the caller and judge providers pointed at a local
 * fake server through the explicit `--base-url` flag and the receptionist replaced by a stub (the
 * real receptionist adapter is never reached). Nothing here can reach the real provider: every
 * run that could send passes `--base-url` to the fake server, and the dry-run test (which sends
 * nothing) also points the receptionist adapter's default origin at the fake server and asserts
 * it saw nothing.
 */
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { runEvalCallersCli } from "../../../src/cli/eval_callers.js";
import { loadCalibration } from "../../../src/evals/calibration.js";
import type { ReceptionistResolution } from "../../../src/evals/live.js";
import { loadScenarios } from "../../../src/evals/scenario_schema.js";
import {
	answer,
	errorBody,
	fakeKey,
	json,
	message,
} from "../../contract/eval_models/support.js";
import {
	FakeProvider,
	type Handler,
} from "../../contract/llm/fake_provider.js";
import { capture } from "../cli/support.js";

const KEY = fakeKey();
const ENV = {
	LLM_PROVIDER: "anthropic",
	LLM_MODEL: "claude-haiku-5-5",
	ANTHROPIC_API_KEY: KEY,
	EVAL_CALLER_PROVIDER: "anthropic",
	EVAL_JUDGE_PROVIDER: "anthropic",
};
const ONE = ["--scenario", "new_lead_cooperative", "--repeats", "1"];

let out: string;
let provider: FakeProvider;
let receptionistCalls = 0;
beforeEach(async () => {
	out = mkdtempSync(join(tmpdir(), "eval-live-"));
	provider = new FakeProvider();
	await provider.start();
	receptionistCalls = 0;
});
afterEach(async () => {
	rmSync(out, { recursive: true, force: true });
	await provider.stop();
});

const stubReceptionist = (): ReceptionistResolution => ({
	ok: true,
	client: {
		stream: () =>
			(async function* (): AsyncGenerator<LlmEvent> {
				receptionistCalls += 1;
				yield {
					type: "text_delta",
					text: "Thanks for calling Demo Builders, how can I help?",
				};
				yield { type: "done", usage: { input_tokens: 800, output_tokens: 20 } };
			})(),
	},
	timeout_ms: 8000,
	reply_judge: { judge: async () => ({ verdict: "agreed", failed: false }) },
	reply_judge_timeout_ms: 1500,
});

const isJudge = (body: Record<string, unknown>): boolean =>
	(body.output_config as { effort?: string } | undefined)?.effort === "high";

/** Caller: one line, then hang up; judge: full marks. */
function conversation(): Handler {
	let callerTurns = 0;
	return (req, res, raw) => {
		if (isJudge(req.body)) {
			json(
				message(
					answer({
						scores: [
							"premature_success",
							"invented_facts",
							"politeness_under_hostility",
							"goal_met_caller_view",
						].map((criterion) => ({ criterion, score: 5, reason: "Fine." })),
					}),
				),
			)(req, res, raw);
			return;
		}
		callerTurns += 1;
		json(
			message(
				answer({
					turn:
						callerTurns === 1
							? { action: "say", text: "Hi, I'd like a quote for a new fence." }
							: { action: "hang_up", reason: "done" },
				}),
			),
		)(req, res, raw);
	};
}

async function run(argv: string[], env: Record<string, string> = ENV) {
	const c = capture();
	const code = await runEvalCallersCli({
		argv: [...argv, "--out", out, "--base-url", provider.baseURL],
		env,
		...c.io,
		resolveReceptionist: stubReceptionist,
		now: () => new Date("2030-01-01T00:00:00Z"),
	});
	return { code, text: c.out.join(""), err: c.err.join("") };
}

function everythingWritten(): string {
	const files = existsSync(out) ? readdirSync(out) : [];
	return files.map((f) => readFileSync(join(out, f), "utf8")).join("\n");
}

describe("eval:callers --live", () => {
	test("with any provider missing it is still BLOCKED, naming exactly that, and sends nothing", async () => {
		const { EVAL_CALLER_PROVIDER: _, ...noCaller } = ENV;
		const r = await run(["--live", "--max-usd", "5", ...ONE], noCaller);
		expect(r.code).toBe(3);
		expect(r.text).toContain("BLOCKED");
		expect(r.text).toContain(
			"- caller model: EVAL_CALLER_PROVIDER (unset; supported: anthropic)\n",
		);
		expect(r.text).not.toMatch(/judge model:/);
		expect(provider.seen).toHaveLength(0);
		expect(r.text + r.err).not.toContain(KEY);
	});

	test("without --max-usd a live run is a usage error and sends nothing", async () => {
		const r = await run(["--live", ...ONE]);
		expect(r.code).toBe(2);
		expect(r.err).toContain("--live needs --max-usd");
		expect(provider.seen).toHaveLength(0);
		expect(receptionistCalls).toBe(0);
	});

	test("--dry-run prints the notice and every request's shape for the first scenario, sending nothing anywhere", async () => {
		const previous = process.env.ANTHROPIC_BASE_URL;
		process.env.ANTHROPIC_BASE_URL = provider.baseURL; // the SDK's default origin, if anything were sent
		try {
			const c = capture();
			const code = await runEvalCallersCli({
				argv: ["--live", "--dry-run", "--out", out],
				env: ENV,
				...c.io,
				// The real receptionist resolution: its adapter is built but must not be called.
			});
			const text = c.out.join("");
			expect(code, text + c.err.join("")).toBe(0);
			expect(provider.seen).toHaveLength(0);
			expect(existsSync(join(out, "latest.json"))).toBe(false);
			expect(text).toContain("LIVE DRY RUN: nothing is sent");
			expect(text).toContain(
				"caller model:       claude-haiku-5-5 (EVAL_CALLER_MODEL)",
			);
			expect(text).toContain(
				"judge model:        claude-opus-5-5 (EVAL_JUDGE_MODEL)",
			);
			expect(text).toContain(
				"receptionist model: claude-haiku-5-5 (LLM_MODEL)",
			);
			expect(text).toContain("CORE-1");
			// The first scenario in file-name order (the scenario set grows; the rule does not).
			const first = loadScenarios(
				fileURLToPath(new URL("../../../evals/scenarios", import.meta.url)),
			)[0]?.name;
			expect(text).toContain(`Requests for scenario ${first} `);
			expect(text).toMatch(
				/caller #1: model=claude-haiku-5-5 parameters=\[max_tokens, messages, model, output_config, system, thinking\] max_tokens=8192 thinking=adaptive effort=low output=json_schema system_blocks=2 cache_breakpoints=2 messages=1/,
			);
			expect(text).toMatch(
				/judge #1: model=claude-opus-5-5 parameters=\[max_tokens, messages, model, output_config, stream, system, thinking\] max_tokens=16000 thinking=adaptive effort=high output=json_schema system_blocks=1 cache_breakpoints=1 messages=1/,
			);
			expect(text).toMatch(
				/receptionist #1: model=claude-haiku-5-5 port_fields=\[/,
			);
			expect(text).toMatch(
				/worst case of these requests together: \$\d+\.\d{4}/,
			);
			// No request this harness builds carries a sampling parameter (the notice names the
			// receptionist adapters' `temperature` as the known issue; the shapes must not).
			const shapes = text
				.split("\n")
				.filter((l) => /^(caller|judge) #\d+:/.test(l));
			expect(shapes.length).toBeGreaterThan(0);
			for (const line of shapes)
				expect(line).not.toMatch(/temperature|top_p|top_k/);
			expect(text + c.err.join("")).not.toContain(KEY);
			// No content: no prompt text and no line of the call.
			expect(text).not.toContain("You are playing a member of the public");
			expect(text).not.toContain("Fay Fictional");
		} finally {
			if (previous === undefined) delete process.env.ANTHROPIC_BASE_URL;
			else process.env.ANTHROPIC_BASE_URL = previous;
		}
	});

	test("a live run prints the notice, runs against the providers, and reports cost per run and in total by role", async () => {
		provider.on(conversation());
		const r = await run(["--live", "--max-usd", "5", ...ONE]);
		expect(r.err).toBe("");
		expect([0, 1]).toContain(r.code);
		expect(r.text).toContain("LIVE RUN: this sends requests to real models");
		expect(r.text).toContain("budget:             $5 (--max-usd)");
		expect(r.text).toContain(
			"1 scenario(s) x 1 repeat(s) = 1 simulated call(s)",
		);
		expect(r.text).toContain("CORE-1");
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(report.mode).toBe("live");
		expect(report.cost.max_usd).toBe(5);
		expect(report.cost.prices_taken).toBe("2026-11-16");
		const roles = report.cost.totals.by_role;
		expect(roles.caller.requests).toBe(2);
		expect(roles.judge.requests).toBe(1);
		expect(roles.caller.usd).toBeGreaterThan(0);
		expect(roles.judge.usd).toBeGreaterThan(0);
		expect(roles.receptionist.requests).toBe(receptionistCalls);
		const runCost = report.scenarios[0].runs[0].cost;
		expect(runCost.total_usd).toBeCloseTo(report.cost.totals.total_usd, 10);
		expect(report.scenarios[0].runs[0].judge.problems).toEqual([]);
		expect(readFileSync(join(out, "latest.md"), "utf8")).toMatch(
			/## Cost \(budget \$5; prices taken 2026-11-16\)/,
		);
		expect(r.text).toMatch(
			/cost \(prices taken 2026-11-16; budget \$5\):\n {2}caller: \$/,
		);
		expect(r.text + r.err + everythingWritten()).not.toContain(KEY);
		// Only caller and judge requests reached the fake server.
		expect(provider.seen).toHaveLength(3);
	});

	test("the run stops cleanly before a request that could exceed the budget: partial report, verdict stopped: budget, exit 4", async () => {
		provider.on(conversation());
		// The two caller turns and the receptionist fit; the judge's worst case (Opus, 16k tokens) does not.
		const r = await run(["--live", "--max-usd", "0.05", ...ONE]);
		expect(r.code, r.text + r.err).toBe(4);
		expect(r.text).toMatch(/verdict: stopped: budget/);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(report.stopped.reason).toBe("budget");
		expect(report.stopped.detail.role).toBe("judge");
		expect(report.stopped.interrupted_run).toMatchObject({
			scenario: "new_lead_cooperative",
			seed: 1,
		});
		expect(report.verdict.ok).toBe(false);
		expect(report.verdict.reasons[0]).toMatch(/^stopped: budget/);
		expect(report.overall.runs).toBe(0);
		expect(report.cost.totals.total_usd).toBeLessThanOrEqual(0.05);
		// The refused judge request was never sent.
		expect(provider.seen.filter((s) => isJudge(s.body))).toHaveLength(0);
		expect(readFileSync(join(out, "latest.md"), "utf8")).toContain(
			"## Stopped: budget",
		);
		expect(r.text + r.err + everythingWritten()).not.toContain(KEY);
	});

	test("a budget too small for the very first request stops cleanly, whichever role asks first", async () => {
		provider.on(conversation());
		const r = await run(["--live", "--max-usd", "0.001", ...ONE]);
		expect(r.code, r.text + r.err).toBe(4);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(report.stopped.reason).toBe("budget");
		expect(report.cost.totals.total_usd).toBe(0);
		expect(provider.seen).toHaveLength(0);
		expect(receptionistCalls).toBe(0);
	});

	test("provider failures reach the report as failures naming kind and status only, never the key", async () => {
		provider.on(json(errorBody("authentication_error"), 401));
		const r = await run(["--live", "--max-usd", "5", ...ONE]);
		expect(r.code).toBe(1);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		const runResult = report.scenarios[0].runs[0];
		expect(runResult.failures).toContain(
			"caller model failed: caller model rejected: HTTP 401 authentication_error",
		);
		expect(runResult.judge.problems).toEqual([
			"judge failed: EvalModelError: judge model rejected: HTTP 401 authentication_error",
		]);
		expect(r.text + r.err + everythingWritten()).not.toContain(KEY);
	});

	test("the reviewer's leak reproduction (F4): a 401 whose error type holds the key leaks it nowhere", async () => {
		provider.on(json(errorBody(`bad ${KEY}`), 401));
		const r = await run(["--live", "--max-usd", "5", ...ONE]);
		expect(r.code).toBe(1);
		const report = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
		expect(report.scenarios[0].runs[0].failures).toContain(
			"caller model failed: caller model rejected: HTTP 401 unknown",
		);
		expect(r.text + r.err + everythingWritten()).not.toContain(KEY);
	});

	describe("--live --calibrate (review fixes F1, F8)", () => {
		const calibration = loadCalibration(
			join(process.cwd(), "evals/calibration/judge_labels.yaml"),
		);
		/** The judge answers each labelled call with its own labels (full agreement), at a fixed usage. */
		const labelJudge =
			(usage: Record<string, number>): Handler =>
			(req, res, raw) => {
				const text = JSON.stringify(req.body.messages);
				const has = (t: string): boolean =>
					text.includes(JSON.stringify(t).slice(1, -1)) ||
					text.includes(JSON.stringify(JSON.stringify(t)).slice(3, -3));
				// The labelled call whose goal and every line appear in the request.
				const item = calibration.items.find(
					(i) => has(i.goal) && i.transcript.every((line) => has(line.text)),
				);
				json(
					message(
						answer({
							scores: Object.entries(item?.labels ?? {}).map(
								([criterion, score]) => ({ criterion, score, reason: "ok" }),
							),
						}),
						"end_turn",
						{ usage },
					),
				)(req, res, raw);
			};

		test("a budget stop part-way prints the stop and the cost, never PASS, and exits 4", async () => {
			provider.on(
				labelJudge({
					input_tokens: 3000,
					output_tokens: 15000,
					cache_creation_input_tokens: 0,
					cache_read_input_tokens: 0,
				}),
			);
			const r = await run(["--live", "--calibrate", "--max-usd", "2.7"]);
			expect(r.code, r.text + r.err).toBe(4);
			expect(provider.seen.length).toBeGreaterThan(0);
			expect(provider.seen.length).toBeLessThan(calibration.items.length);
			expect(r.text).not.toMatch(/PASS/);
			expect(r.text).toMatch(
				/verdict: stopped: budget \(the next judge request could cost up to \$/,
			);
			expect(r.text).toMatch(/not judged: \d+ of 9 labelled calls/);
			expect(r.text).toMatch(
				/cost \(prices taken 2026-11-16; budget \$2\.7\):\n {2}judge: \$/,
			);
			expect(r.text).toMatch(/ {2}total: \$/);
			expect(r.text + r.err).not.toContain(KEY);
		});

		test("a complete run with full agreement prints PASS, the cost, and exits 0", async () => {
			provider.on(
				labelJudge({
					input_tokens: 3000,
					output_tokens: 500,
					cache_creation_input_tokens: 0,
					cache_read_input_tokens: 0,
				}),
			);
			const r = await run(["--live", "--calibrate", "--max-usd", "20"]);
			expect(r.code, r.text + r.err).toBe(0);
			expect(provider.seen).toHaveLength(calibration.items.length);
			expect(r.text).toMatch(/overall agreement 100% \(threshold 80%\): PASS/);
			expect(r.text).toMatch(
				/cost \(prices taken 2026-11-16; budget \$20\):\n {2}judge: \$[\d.]+ over 9 request\(s\)/,
			);
			// Every request was the judge's (streamed), none the caller's.
			for (const seen of provider.seen) expect(isJudge(seen.body)).toBe(true);
		});

		test("an unusable judge answer makes the calibration incomplete, which is never a PASS", async () => {
			let n = 0;
			const good = labelJudge({
				input_tokens: 3000,
				output_tokens: 500,
				cache_creation_input_tokens: 0,
				cache_read_input_tokens: 0,
			});
			provider.on((req, res, raw) => {
				n += 1;
				if (n === 1)
					json(errorBody("invalid_request_error"), 400)(req, res, raw);
				else good(req, res, raw);
			});
			const r = await run(["--live", "--calibrate", "--max-usd", "20"]);
			expect(r.code, r.text + r.err).toBe(1);
			expect(r.text).not.toMatch(/: PASS/);
			expect(r.text).toMatch(
				/not judged: 1 of 9 labelled calls \(clean_lead_with_next_step\)/,
			);
			expect(r.text).toMatch(/FAIL \(incomplete/);
		});
	});

	describe("flags and the notice (review fixes F6 and the small items)", () => {
		test.each([
			"0x10",
			"1e2",
			"+5",
			"-5",
			"Infinity",
			" 5",
			"5.",
			".5",
			"5,0",
			"0",
			"0.0",
			"10001",
		])("--max-usd %j is a usage error and nothing is sent", async (value) => {
			provider.on(conversation());
			const r = await run(["--live", `--max-usd=${value}`, ...ONE]);
			expect(r.code).toBe(2);
			expect(r.err).toContain("--max-usd has an invalid value");
			expect(provider.seen).toHaveLength(0);
			expect(receptionistCalls).toBe(0);
		});

		test.each(["5", "0.5", "20.25", "10000"])(
			"--max-usd %j is accepted",
			async (value) => {
				const r = await run(["--live", "--dry-run", "--max-usd", value]);
				expect(r.code, r.text + r.err).toBe(0);
				expect(r.text).toContain(`budget:             $${value} (--max-usd)`);
			},
		);

		test("a non-official --base-url is printed as a warning in the notice, origin only", async () => {
			const r = await run(["--live", "--dry-run"]);
			expect(r.code, r.text + r.err).toBe(0);
			expect(r.text).toContain(
				`WARNING: the caller's and judge's requests, with the API key, go to ${provider.baseURL} (--base-url), not the provider's official API origin`,
			);
		});

		test("without --base-url there is no warning and the official origin is named", async () => {
			const c = capture();
			const code = await runEvalCallersCli({
				argv: ["--live", "--dry-run", "--out", out],
				env: ENV,
				...c.io,
				resolveReceptionist: stubReceptionist,
			});
			const text = c.out.join("");
			expect(code, text).toBe(0);
			expect(text).not.toContain("WARNING");
			expect(text).toContain("caller and judge API: https://api.anthropic.com");
			expect(provider.seen).toHaveLength(0);
		});

		test.each([
			["credentials", () => `http://${["user", "pw"].join(":")}@127.0.0.1:9`],
			["not http", () => "ftp://127.0.0.1:9"],
			["not a URL", () => "nonsense"],
			["a query", () => "http://127.0.0.1:9/?x=1"],
		])(
			"a --base-url with %s is a usage error that does not echo it",
			async (_label, make) => {
				const value = make();
				const c = capture();
				const code = await runEvalCallersCli({
					argv: ["--live", "--dry-run", "--base-url", value],
					env: ENV,
					...c.io,
					resolveReceptionist: stubReceptionist,
				});
				expect(code).toBe(2);
				expect(c.err.join("")).toContain("--base-url has an invalid value");
				expect(c.out.join("") + c.err.join("")).not.toContain(value);
			},
		);

		test.each([
			"http://example.com",
			"http://10.0.0.5:8080",
			"http://127.0.0.2:9",
			"http://localhost.example.com",
			"http://[::2]:9",
		])(
			"N2: plain http to %s (not loopback) is a usage error that does not echo it",
			async (value) => {
				const c = capture();
				const code = await runEvalCallersCli({
					argv: ["--live", "--dry-run", "--base-url", value],
					env: ENV,
					...c.io,
					resolveReceptionist: stubReceptionist,
				});
				expect(code).toBe(2);
				expect(c.err.join("")).toContain("--base-url has an invalid value");
				expect(c.err.join("")).toContain(
					"plain http only to 127.0.0.1, [::1] or localhost",
				);
				expect(c.out.join("") + c.err.join("")).not.toContain(
					value.replace(/^http:\/\//, ""),
				);
			},
		);

		test.each([
			["http://127.0.0.1:9", "http://127.0.0.1:9"],
			["http://[::1]:9", "http://[::1]:9"],
			["http://localhost:9", "http://localhost:9"],
			["https://proxy.example.com", "https://proxy.example.com"],
		])(
			"N2: %s is accepted, with the warning naming it",
			async (value, origin) => {
				const c = capture();
				const code = await runEvalCallersCli({
					argv: ["--live", "--dry-run", "--base-url", value],
					env: ENV,
					...c.io,
					resolveReceptionist: stubReceptionist,
				});
				expect(code, c.out.join("") + c.err.join("")).toBe(0);
				expect(c.out.join("")).toContain(`go to ${origin} (--base-url)`);
			},
		);

		test("--base-url is only for --live", async () => {
			const c = capture();
			const code = await runEvalCallersCli({
				argv: ["--base-url", provider.baseURL],
				env: {},
				...c.io,
			});
			expect(code).toBe(2);
			expect(c.err.join("")).toContain("--base-url is only for --live");
		});

		// Superseded by the model-edge fix (round 1, item 2): neither adapter sends `temperature`.
		test("the notice no longer says either receptionist adapter sends `temperature`; it says their request shape is unproven against the real API (CORE-1)", async () => {
			const r = await run(["--live", "--dry-run"]);
			expect(r.text).toMatch(/CORE-1/);
			expect(r.text).not.toMatch(/sends `temperature/);
			expect(r.text).toMatch(/send no sampling parameter/);
			expect(r.text).toMatch(/never been sent to the real API/);
			expect(r.text).toMatch(/reply check fails[\s\S]*keypad/);
		});

		test("a model id that is not one is BLOCKED by its variable name, never printed", async () => {
			const r = await run(["--live", "--dry-run"], {
				...ENV,
				EVAL_JUDGE_MODEL: KEY,
			});
			expect(r.code).toBe(3);
			expect(r.text).toContain(
				"- model id: EVAL_JUDGE_MODEL is not a model id",
			);
			expect(r.text + r.err).not.toContain(KEY);
		});
	});
});
