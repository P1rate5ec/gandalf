/**
 * `pnpm practice`: short simulated calls against the owner's current business file, through
 * the evaluation harness, and one page of results in plain words.
 *
 * Usage: tsx src/cli/practice.ts [--business FILE] [--only NAME]... [--out DIR] [--json]
 *        tsx src/cli/practice.ts --real --max-usd AMOUNT ...
 *
 * The caller and the answerer are scripted and nothing is sent. --real uses real models (the
 * same settings as `pnpm eval:callers --live`) and needs --max-usd; the run stops before any
 * request that could pass it. The file is OWNER_BUSINESS_CONFIG unless --business names it.
 * Exit: 0 nothing wrong; 1 something was wrong; 2 usage; 3 BLOCKED; 4 stopped by the cap.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_BUSINESS_CONFIG_PATH } from "../config/business.js";
import { readBusinessFile } from "../config/business_file.js";
import { Budget } from "../evals/budget.js";
import { runHarness } from "../evals/harness.js";
import {
	type ReceptionistResolution,
	resolveLiveEvalProviders,
} from "../evals/live.js";
import {
	PracticeAnswerer,
	type PracticePage,
	practiceBusiness,
	practiceCalls,
	practicePage,
	practiceScenario,
} from "../evals/practice.js";
import { loadPrices } from "../evals/pricing.js";
import { writeReport } from "../evals/report.js";
import { loadRubric } from "../evals/rubric.js";
import { ScriptedCaller } from "../evals/scripted_caller.js";
import { ScriptedJudge } from "../evals/scripted_judge.js";
import { resolveLiveModel } from "./live_model.js";
import { isDirectRun } from "./open_database.js";

const repoPath = (path: string): string =>
	fileURLToPath(new URL(`../../${path}`, import.meta.url));

const USAGE =
	"usage: pnpm practice [--business FILE] [--only NAME]... [--out DIR] [--json] [--real --max-usd AMOUNT]\n";

export interface PracticeContext {
	argv: readonly string[];
	env: Readonly<Record<string, string | undefined>>;
	stdout(text: string): void;
	stderr(text: string): void;
	now?: () => Date;
	/** Tests only. */
	resolveReceptionist?: (
		env: Readonly<Record<string, string | undefined>>,
	) => ReceptionistResolution;
}

export async function runPracticeCli(ctx: PracticeContext): Promise<number> {
	const usage = (message: string): number => {
		ctx.stderr(`practice: ${message}\n${USAGE}`);
		return 2;
	};
	let values: {
		business?: string | undefined;
		only?: string[] | undefined;
		out?: string | undefined;
		json: boolean;
		real: boolean;
		"max-usd"?: string | undefined;
	};
	try {
		values = parseArgs({
			args: [...ctx.argv],
			strict: true,
			allowPositionals: false,
			options: {
				business: { type: "string" },
				only: { type: "string", multiple: true },
				out: { type: "string" },
				json: { type: "boolean", default: false },
				real: { type: "boolean", default: false },
				"max-usd": { type: "string" },
			},
		}).values;
	} catch {
		return usage("an argument is not known");
	}
	const cap = values["max-usd"];
	if (values.real !== (cap !== undefined))
		return usage("--real and --max-usd go together");
	if (cap !== undefined && (!/^\d{1,3}(\.\d+)?$/.test(cap) || Number(cap) <= 0))
		return usage("--max-usd has an invalid value");
	const path = resolve(
		values.business ||
			ctx.env.OWNER_BUSINESS_CONFIG ||
			DEFAULT_BUSINESS_CONFIG_PATH,
	);
	let business: ReturnType<typeof practiceBusiness>;
	try {
		business = practiceBusiness(
			(readBusinessFile(path).raw ?? {}) as Record<string, unknown>,
		);
	} catch {
		return usage("the business file cannot be read");
	}
	const all = practiceCalls(business.raw);
	const only = values.only ?? [];
	if (only.some((name) => !all.some((c) => c.name === name)))
		return usage(
			`a call is not known (known: ${all.map((c) => c.name).join(", ")})`,
		);
	const calls =
		only.length === 0 ? all : all.filter((c) => only.includes(c.name));
	let live: Extract<
		ReturnType<typeof resolveLiveEvalProviders>,
		{ ok: true }
	> | null = null;
	let budget: Budget | undefined;
	const prices = loadPrices();
	if (cap !== undefined) {
		budget = new Budget(Number(cap), prices);
		const providers = resolveLiveEvalProviders(
			ctx.env,
			(ctx.resolveReceptionist ?? resolveLiveModel)(ctx.env),
			{ spend: budget, prices },
		);
		if (!providers.ok) {
			ctx.stderr(
				`practice BLOCKED: real models are not set up. Nothing was run. Missing:\n${providers.missing.map((m) => `- ${m}\n`).join("")}`,
			);
			return 3;
		}
		live = providers;
	}
	const report = await runHarness({
		mode: live === null ? "stand-in" : "live",
		scenarios: calls.map((call) => practiceScenario(call, business)),
		demo: business,
		rubric: loadRubric(repoPath("evals/rubric.yaml")),
		repeats: 1,
		base_seed: 1,
		thresholds: { min_pass_rate: 1 },
		caller: (scenario, seed) =>
			live?.caller ?? new ScriptedCaller(scenario.caller_stand_in, seed),
		judge: () => live?.judge ?? new ScriptedJudge(),
		receptionist: () => live?.receptionist ?? new PracticeAnswerer(calls),
		...(live === null
			? {}
			: {
					reply_judge: live.reply_judge,
					reply_judge_timeout_ms: live.reply_judge_timeout_ms,
					llm_timeout_ms: live.receptionist_timeout_ms,
					caller_timeout_ms: live.caller_deadline_ms,
					judge_timeout_ms: live.judge_deadline_ms,
					prices_taken: prices.taken,
				}),
		...(budget === undefined ? {} : { budget }),
		now: ctx.now ?? (() => new Date()),
	});
	const result = practicePage(calls, business, report);
	const out = resolve(values.out ?? repoPath("var/practice"));
	const file = save(out, result);
	writeReport(report, join(out, "full"));
	ctx.stdout(
		values.json
			? `${JSON.stringify({ ...result, file, transcripts: transcriptsOf(calls, report) })}\n`
			: `${result.page}\nThe page: ${file}\n`,
	);
	if (report.stopped !== undefined) return 4;
	return result.wrong > 0 ? 1 : 0;
}

/** Each call's lines as the phone shows them (D-164): who spoke and what was said, in order. */
export function transcriptsOf(
	calls: readonly { name: string; topic: string; question: string }[],
	report: Awaited<ReturnType<typeof runHarness>>,
): {
	name: string;
	question: string;
	lines: { who: "caller" | "receptionist" | "event"; text: string }[];
}[] {
	return calls.flatMap((call) => {
		const run = report.scenarios.find(
			(s) => s.name === `practice_${call.topic}`,
		)?.runs[0];
		return run === undefined
			? []
			: [
					{
						name: call.name,
						question: call.question,
						lines: run.transcript.map((line) => ({
							who: line.who,
							text: line.text,
						})),
					},
				];
	});
}

function save(out: string, result: PracticePage): string {
	mkdirSync(out, { recursive: true, mode: 0o700 });
	const file = join(out, "practice.md");
	writeFileSync(file, result.page, { mode: 0o600 });
	return file;
}

if (isDirectRun(import.meta.url))
	process.exitCode = await runPracticeCli({
		argv: process.argv.slice(2).filter((arg) => arg !== "--"),
		env: process.env,
		stdout: (text) => void process.stdout.write(text),
		stderr: (text) => void process.stderr.write(text),
	});
