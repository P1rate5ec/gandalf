/**
 * `pnpm eval:callers`: the simulated-caller evaluation harness (design note
 * docs/superpowers/specs/2026-11-15-eval-harness.md). A caller converses with the real
 * receptionist brain; each run is graded first by code (database end state and hard rules),
 * then by a rubric judge; every scenario runs N times and is reported as rates.
 *
 * Usage: tsx src/cli/eval_callers.ts [--repeats N] [--seed S] [--scenario NAME]... [--tag TAG]...
 *          [--scenarios-dir DIR] [--out DIR] [--min-pass-rate X] [--min-judge-rate X]
 *        tsx src/cli/eval_callers.ts --calibrate [--min-agreement X]
 *        tsx src/cli/eval_callers.ts --live --max-usd AMOUNT [--base-url URL] ...
 *        tsx src/cli/eval_callers.ts --live --dry-run
 *
 * --tag keeps the scenarios carrying any of the given tags (with --scenario, only named ones that
 * carry one), so a cheap subset can be run live; an unknown tag is a usage error.
 *
 * Without --live every model role is a deterministic stand-in (scripted caller, the scenario's
 * scripted receptionist model, a rule judge): that proves the wiring, never a model's behaviour.
 * --live needs a receptionist, a caller and a judge provider and a price for each model; with any
 * missing it prints BLOCKED naming what is missing and exits 3. A live run needs --max-usd and
 * stops before any request that could take spending past it. --live --dry-run builds every
 * request for the first scenario and prints their shapes, sending nothing. The caller's and
 * judge's requests go to the provider's official API origin unless --base-url names another
 * (the notice then warns, since the key goes there too); ANTHROPIC_BASE_URL is not used for them.
 *
 * Exit: 0 thresholds hold; 1 a threshold failed; 2 usage or scenario error; 3 BLOCKED;
 * 4 stopped: budget (a partial report is written).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Budget } from "../evals/budget.js";
import { loadCalibration, measureAgreement } from "../evals/calibration.js";
import {
	DEMO_BUSINESS_DIR,
	type DemoBusiness,
	loadDemoBusiness,
} from "../evals/demo_business.js";
import { dryRun } from "../evals/dry_run.js";
import { type HarnessOptions, runHarness } from "../evals/harness.js";
import {
	type LiveEvalProviders,
	type ReceptionistResolution,
	resolveLiveEvalProviders,
} from "../evals/live.js";
import {
	type JudgeModel,
	NO_SPEND_GUARD,
	type RequestShape,
} from "../evals/ports.js";
import { loadPrices, type PriceTable, worstCaseUsd } from "../evals/pricing.js";
import {
	type ReleaseUnit,
	type ReleaseUnitModels,
	receptionistSurface,
	releaseUnit,
} from "../evals/release_unit.js";
import {
	costLines,
	hardRuleFailureLines,
	withTags,
	writeReport,
} from "../evals/report.js";
import { loadRubric } from "../evals/rubric.js";
import {
	loadScenarios,
	SCENARIO_TAGS,
	type Scenario,
} from "../evals/scenario_schema.js";
import { ScriptedCaller } from "../evals/scripted_caller.js";
import { ScriptedJudge } from "../evals/scripted_judge.js";
import { resolveLiveModel } from "./live_model.js";
import { isDirectRun } from "./open_database.js";

const repoPath = (path: string): string =>
	fileURLToPath(new URL(`../../${path}`, import.meta.url));

const DEFAULT_SCENARIOS_DIR = repoPath("evals/scenarios");
const DEFAULT_OUT_DIR = repoPath("var/evals");
const RUBRIC_PATH = repoPath("evals/rubric.yaml");
const CALIBRATION_PATH = repoPath("evals/calibration/judge_labels.yaml");
const DEFAULT_REPEATS = 3;
const DEFAULT_SEED = 1;
const DEFAULT_MIN_AGREEMENT = 0.8;
/** The BLOCKED convention of `pnpm test:pg` (src/cli/run_pg_tests.ts). */
const BLOCKED_EXIT = 3;
const BUDGET_STOP_EXIT = 4;

const USAGE =
	"usage: tsx src/cli/eval_callers.ts [--live --max-usd AMOUNT | --live --dry-run] [--base-url URL] [--repeats N] [--seed S] [--scenario NAME]... [--tag TAG]... [--scenarios-dir DIR] [--out DIR] [--min-pass-rate X] [--min-judge-rate X] | --calibrate [--min-agreement X]\n";

export interface EvalCallersContext {
	argv: readonly string[];
	/** The process environment, used only to resolve live providers. */
	env: Readonly<Record<string, string | undefined>>;
	stdout(text: string): void;
	stderr(text: string): void;
	now?: () => Date;
	/** Tests only: resolve the receptionist without the real adapter (default: resolveLiveModel). */
	resolveReceptionist?: (
		env: Readonly<Record<string, string | undefined>>,
	) => ReceptionistResolution;
}

class UsageError extends Error {}

function number(
	value: string | undefined,
	name: string,
	fallback: number,
	check: (n: number) => boolean,
): number {
	if (value === undefined) return fallback;
	const n = Number(value);
	if (value.trim() === "" || !Number.isFinite(n) || !check(n))
		throw new UsageError(`--${name} has an invalid value`);
	return n;
}

const isRate = (n: number): boolean => n >= 0 && n <= 1;

/** A plain decimal: digits, optionally a point and more digits. No sign, exponent, hex or spaces. */
const PLAIN_DECIMAL = /^\d+(\.\d+)?$/;

function maxUsd(value: string): number {
	const n = Number(value);
	if (!PLAIN_DECIMAL.test(value) || !Number.isFinite(n) || n <= 0 || n > 10_000)
		throw new UsageError("--max-usd has an invalid value");
	return n;
}

/** The only hosts plain http may go to: the key would otherwise travel unencrypted. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
	"127.0.0.1",
	"[::1]",
	"localhost",
]);

/**
 * An https origin, or a plain http origin on this machine (127.0.0.1, [::1], localhost), with
 * nothing else: no credentials, no query, no fragment, no path. The value is never echoed (it
 * may hold a credential).
 */
function baseUrl(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new UsageError("--base-url has an invalid value");
	}
	if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname))
		throw new UsageError(
			"--base-url has an invalid value (plain http only to 127.0.0.1, [::1] or localhost; any other host must be https)",
		);
	if (
		(url.protocol !== "https:" && url.protocol !== "http:") ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		(url.pathname !== "/" && url.pathname !== "")
	)
		throw new UsageError(
			"--base-url has an invalid value (an https origin, or http to this machine only: no credentials, path or query)",
		);
	return url.origin;
}

function parse(argv: readonly string[]) {
	const { values } = parseArgs({
		args: [...argv],
		strict: true,
		allowPositionals: false,
		options: {
			live: { type: "boolean", default: false },
			"dry-run": { type: "boolean", default: false },
			"max-usd": { type: "string" },
			"base-url": { type: "string" },
			calibrate: { type: "boolean", default: false },
			repeats: { type: "string" },
			seed: { type: "string" },
			scenario: { type: "string", multiple: true },
			tag: { type: "string", multiple: true },
			"scenarios-dir": { type: "string" },
			out: { type: "string" },
			"min-pass-rate": { type: "string" },
			"min-judge-rate": { type: "string" },
			"min-agreement": { type: "string" },
			help: { type: "boolean", default: false },
		},
	});
	const minJudge = values["min-judge-rate"];
	const maxUsdValue = values["max-usd"];
	const baseUrlValue = values["base-url"];
	if (values["dry-run"] && !values.live)
		throw new UsageError("--dry-run is only for --live");
	if (maxUsdValue !== undefined && !values.live)
		throw new UsageError("--max-usd is only for --live");
	if (baseUrlValue !== undefined && !values.live)
		throw new UsageError("--base-url is only for --live");
	const tags = values.tag ?? [];
	const unknownTags = tags.filter(
		(t) => !(SCENARIO_TAGS as readonly string[]).includes(t),
	);
	if (unknownTags.length > 0)
		throw new UsageError(
			`unknown tag(s): ${unknownTags.join(", ")} (known: ${SCENARIO_TAGS.join(", ")})`,
		);
	return {
		live: values.live,
		dry_run: values["dry-run"],
		max_usd: maxUsdValue === undefined ? undefined : maxUsd(maxUsdValue),
		base_url: baseUrlValue === undefined ? undefined : baseUrl(baseUrlValue),
		calibrate: values.calibrate,
		help: values.help,
		repeats: number(
			values.repeats,
			"repeats",
			DEFAULT_REPEATS,
			(n) => Number.isInteger(n) && n >= 1 && n <= 100,
		),
		seed: number(
			values.seed,
			"seed",
			DEFAULT_SEED,
			(n) => Number.isInteger(n) && n >= 0,
		),
		names: values.scenario ?? [],
		tags,
		scenarios_dir: resolve(values["scenarios-dir"] ?? DEFAULT_SCENARIOS_DIR),
		out: resolve(values.out ?? DEFAULT_OUT_DIR),
		min_pass_rate: number(values["min-pass-rate"], "min-pass-rate", 1, isRate),
		min_judge_rate:
			minJudge === undefined
				? undefined
				: number(minJudge, "min-judge-rate", 0, isRate),
		min_agreement: number(
			values["min-agreement"],
			"min-agreement",
			DEFAULT_MIN_AGREEMENT,
			isRate,
		),
	};
}

function select(
	all: Scenario[],
	names: readonly string[],
	tags: readonly string[],
): Scenario[] {
	const unknown = names.filter((n) => !all.some((s) => s.name === n));
	if (unknown.length > 0)
		throw new UsageError(`unknown scenario(s): ${unknown.join(", ")}`);
	const named =
		names.length === 0 ? all : all.filter((s) => names.includes(s.name));
	if (tags.length === 0) return named;
	const tagged = named.filter((s) => s.tags.some((t) => tags.includes(t)));
	if (tagged.length === 0)
		throw new UsageError(
			`no scenario${names.length === 0 ? "" : " of those named"} has tag(s): ${tags.join(", ")}`,
		);
	return tagged;
}

interface CalibrateLive {
	budget: Budget;
	judge_timeout_ms: number;
	prices_taken: string;
}

function budgetStopLine(budget: Budget): string | undefined {
	const d = budget.stop;
	if (d === undefined) return undefined;
	return `verdict: stopped: budget (the next ${d.role} request could cost up to $${d.next_request_usd.toFixed(4)}; $${d.spent_usd.toFixed(4)} of $${d.max_usd} was spent; the calibration is partial)\n`;
}

async function calibrate(
	ctx: EvalCallersContext,
	judge: JudgeModel,
	minAgreement: number,
	live?: CalibrateLive,
): Promise<number> {
	const rubric = loadRubric(RUBRIC_PATH);
	const report = await measureAgreement(
		judge,
		rubric,
		loadCalibration(CALIBRATION_PATH),
		live === undefined
			? {}
			: {
					timeout_ms: live.judge_timeout_ms,
					stopped: () => live.budget.stop !== undefined,
				},
	);
	ctx.stdout(
		`eval:callers calibration, judge: ${report.judge}: ${report.items} labelled calls, tolerance ${report.tolerance}\n`,
	);
	for (const [criterion, entry] of Object.entries(report.per_criterion))
		ctx.stdout(
			`  ${criterion.padEnd(28)} agreement ${entry.agreed}/${entry.total} (${Math.round(entry.rate * 100)}%)\n`,
		);
	for (const d of report.disagreements)
		ctx.stdout(
			`  - ${d.item} ${d.criterion}: label ${d.label}, judge ${d.got ?? "none"}\n`,
		);
	if (!report.complete)
		ctx.stdout(
			`not judged: ${report.unjudged.length} of ${report.items} labelled calls (${report.unjudged.join(", ")})\n`,
		);
	if (live !== undefined)
		ctx.stdout(
			`cost (prices taken ${live.prices_taken}; budget $${live.budget.maxUsd}):\n${costLines(
				live.budget.totals(),
			)
				.map((l) => `  ${l}\n`)
				.join("")}`,
		);
	const rate = `overall agreement ${Math.round(report.overall_rate * 100)}% (threshold ${Math.round(minAgreement * 100)}%)`;
	const stop = live === undefined ? undefined : budgetStopLine(live.budget);
	if (stop !== undefined) {
		ctx.stdout(`${rate}: not a result\n${stop}`);
		ctx.stdout(`CAVEAT: ${report.caveat}\n`);
		return BUDGET_STOP_EXIT;
	}
	const ok = report.complete && report.overall_rate >= minAgreement;
	ctx.stdout(
		`${rate}: ${
			ok
				? "PASS"
				: report.complete
					? "FAIL"
					: `FAIL (incomplete: ${report.unjudged.length} labelled call(s) not judged; an incomplete calibration is never a pass)`
		}\n`,
	);
	ctx.stdout(`CAVEAT: ${report.caveat}\n`);
	return ok ? 0 : 1;
}

const git = (args: readonly string[]): string =>
	execFileSync("git", [...args], {
		cwd: repoPath(""),
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		maxBuffer: 64 * 1024 * 1024,
	});

/**
 * The release unit of this run, from what the run uses. When it cannot be established (no git,
 * a commit id that is refused) nothing is stamped, one line says why, and the run goes on.
 */
export function stampRelease(
	run: (args: readonly string[]) => string,
	ctx: Pick<EvalCallersContext, "stdout">,
	models: ReleaseUnitModels,
	demo: DemoBusiness,
): ReleaseUnit | undefined {
	try {
		const commit = run(["rev-parse", "HEAD"]).trim();
		// --no-optional-locks: a read-only status must not take the index lock others may need.
		// --untracked-files=all: a user's git settings must not hide new files.
		const status = run([
			"--no-optional-locks",
			"status",
			"--porcelain",
			"--untracked-files=all",
		]);
		return releaseUnit({
			models,
			...receptionistSurface(demo.config),
			businessConfig: readFileSync(
				join(DEMO_BUSINESS_DIR, "business.yaml"),
				"utf8",
			),
			rubric: readFileSync(RUBRIC_PATH, "utf8"),
			commit,
			dirty: status.trim() !== "",
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		ctx.stdout(`release unit: none (${reason.split("\n")[0]})\n`);
		return undefined;
	}
}

export async function runEvalCallersCli(
	ctx: EvalCallersContext,
): Promise<number> {
	let args: ReturnType<typeof parse>;
	try {
		args = parse(ctx.argv);
	} catch (error) {
		ctx.stderr(
			`eval:callers: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`,
		);
		return 2;
	}
	if (args.help) {
		ctx.stdout(USAGE);
		return 0;
	}
	let live: HarnessOptions["receptionist"] | undefined;
	let caller: HarnessOptions["caller"] = (s, seed) =>
		new ScriptedCaller(s.caller_stand_in, seed);
	let judge: () => JudgeModel = () => new ScriptedJudge();
	let replyJudge: Pick<
		HarnessOptions,
		"reply_judge" | "reply_judge_timeout_ms" | "llm_timeout_ms"
	> = {};
	let budget: Budget | undefined;
	let liveTimeouts: Pick<
		HarnessOptions,
		"caller_timeout_ms" | "judge_timeout_ms"
	> = {};
	let pricesTaken: string | undefined;
	let models: ReleaseUnitModels = {
		receptionist: "scripted",
		caller: "scripted",
		judge: "scripted",
	};
	if (args.live) {
		const prices = loadPrices();
		budget =
			args.max_usd === undefined ? undefined : new Budget(args.max_usd, prices);
		const providers = resolveLiveEvalProviders(
			ctx.env,
			(ctx.resolveReceptionist ?? resolveLiveModel)(ctx.env),
			{
				spend: budget ?? NO_SPEND_GUARD,
				prices,
				...(args.base_url === undefined ? {} : { baseURL: args.base_url }),
			},
		);
		if (!providers.ok) {
			ctx.stdout(
				`eval:callers BLOCKED: --live needs a configured receptionist model, caller model and judge model, and a price for each. Nothing was run. Missing:\n${providers.missing.map((m) => `- ${m}\n`).join("")}`,
			);
			return BLOCKED_EXIT;
		}
		let scenarios: Scenario[];
		try {
			scenarios = select(
				loadScenarios(args.scenarios_dir),
				args.names,
				args.tags,
			);
		} catch (error) {
			ctx.stderr(
				`eval:callers: ${error instanceof Error ? error.message : String(error)}\n`,
			);
			return 2;
		}
		if (args.dry_run) {
			ctx.stdout(liveNotice(providers, prices, args, scenarios.length, "dry"));
			return printDryRun(ctx, providers, prices, scenarios, args.seed);
		}
		if (budget === undefined) {
			ctx.stderr(
				`eval:callers: --live needs --max-usd AMOUNT, the most this run may spend (try --live --dry-run first)\n${USAGE}`,
			);
			return 2;
		}
		ctx.stdout(
			liveNotice(
				providers,
				prices,
				args,
				args.calibrate ? 0 : scenarios.length,
				"live",
			),
		);
		live = () => providers.receptionist;
		caller = () => providers.caller;
		judge = () => providers.judge;
		replyJudge = {
			reply_judge: providers.reply_judge,
			reply_judge_timeout_ms: providers.reply_judge_timeout_ms,
			llm_timeout_ms: providers.receptionist_timeout_ms,
		};
		liveTimeouts = {
			caller_timeout_ms: providers.caller_deadline_ms,
			judge_timeout_ms: providers.judge_deadline_ms,
		};
		pricesTaken = prices.taken;
		models = {
			receptionist: providers.models.receptionist,
			caller: providers.models.caller,
			judge: providers.models.judge,
		};
	}
	if (args.calibrate)
		return calibrate(
			ctx,
			judge(),
			args.min_agreement,
			budget === undefined ||
				liveTimeouts.judge_timeout_ms === undefined ||
				pricesTaken === undefined
				? undefined
				: {
						budget,
						judge_timeout_ms: liveTimeouts.judge_timeout_ms,
						prices_taken: pricesTaken,
					},
		);
	let scenarios: Scenario[];
	try {
		scenarios = select(
			loadScenarios(args.scenarios_dir),
			args.names,
			args.tags,
		);
	} catch (error) {
		ctx.stderr(
			`eval:callers: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		return 2;
	}
	const mode = live === undefined ? "stand-in" : "live";
	ctx.stdout(
		`eval:callers: ${scenarios.length} scenario(s) x ${args.repeats} run(s), ${mode} mode${mode === "stand-in" ? " (scripted caller, scripted receptionist model, scripted judge: proves the wiring, not a model)" : " (spends real tokens)"}\n`,
	);
	const demo = loadDemoBusiness();
	// Taken before the run: what the tree held when the calls were made.
	const release = stampRelease(git, ctx, models, demo);
	const report = await runHarness({
		mode,
		scenarios,
		demo,
		...(release === undefined ? {} : { release_unit: release }),
		rubric: loadRubric(RUBRIC_PATH),
		repeats: args.repeats,
		base_seed: args.seed,
		thresholds: {
			min_pass_rate: args.min_pass_rate,
			...(args.min_judge_rate === undefined
				? {}
				: { min_judge_rate: args.min_judge_rate }),
		},
		caller,
		judge,
		...(live === undefined ? {} : { receptionist: live }),
		...replyJudge,
		...liveTimeouts,
		...(budget === undefined ? {} : { budget }),
		...(pricesTaken === undefined ? {} : { prices_taken: pricesTaken }),
		now: ctx.now ?? (() => new Date()),
		onRun(scenario, run) {
			const broken = [
				...run.failures,
				// Echoed caller figures are labelled; they still fail the run.
				...hardRuleFailureLines(run).map((line) => `hard rule ${line}`),
			];
			ctx.stdout(
				`${run.not_measured !== undefined ? "NOT MEASURED" : run.passed ? "PASS" : "FAIL"} ${scenario.name} seed=${run.seed} turns=${run.turns} judge=${run.judge.passed ? "pass" : "fail"}\n`,
			);
			if (run.not_measured !== undefined)
				ctx.stdout(`     - ${run.not_measured}\n`);
			for (const line of broken) ctx.stdout(`     - ${line}\n`);
			for (const note of run.notes ?? []) ctx.stdout(`     NOTE: ${note}\n`);
		},
	});
	const paths = writeReport(
		withTags(report, new Map(scenarios.map((s) => [s.name, s.tags]))),
		args.out,
	);
	const o = report.overall;
	ctx.stdout(
		`\nruns: ${o.passed}/${o.runs} passed (${Math.round(o.pass_rate * 100)}%); scenarios with all runs passed: ${Math.round(o.pass_all_rate * 100)}%; judge passed ${Math.round(o.judge_pass_rate * 100)}%\nmeasured: ${o.measured}/${o.runs} runs (not measured: ${o.not_measured})\n`,
	);
	if (report.cost !== undefined)
		ctx.stdout(
			`cost (prices taken ${report.cost.prices_taken}; budget $${report.cost.max_usd}):\n${costLines(
				report.cost.totals,
			)
				.map((l) => `  ${l}\n`)
				.join("")}`,
		);
	if (release !== undefined)
		ctx.stdout(
			`release unit: ${release.id} (commit ${release.commit.slice(0, 12)}${release.dirty ? ", uncommitted changes" : ""})\n`,
		);
	ctx.stdout(`report: ${paths[0]}\nsummary: ${paths[1]}\n`);
	if (report.stopped !== undefined) {
		ctx.stdout(
			`verdict: stopped: budget (${report.verdict.reasons.join("; ")})\n`,
		);
		return BUDGET_STOP_EXIT;
	}
	ctx.stdout(
		report.verdict.ok
			? "verdict: PASS (thresholds hold)\n"
			: `verdict: FAIL (${report.verdict.reasons.join("; ")})\n`,
	);
	return report.verdict.ok ? 0 : 1;
}

type LiveReady = Extract<LiveEvalProviders, { ok: true }>;

/** One screen before a live run (or a dry run): models, budget, size, and the known issue. */
function liveNotice(
	p: LiveReady,
	prices: PriceTable,
	args: ReturnType<typeof parse>,
	scenarios: number,
	kind: "live" | "dry",
): string {
	const size =
		scenarios === 0
			? "calibration: one judgement per labelled call"
			: `${scenarios} scenario(s) x ${args.repeats} repeat(s) = ${scenarios * args.repeats} simulated call(s)`;
	return [
		kind === "live"
			? "eval:callers LIVE RUN: this sends requests to real models and spends real money."
			: "eval:callers LIVE DRY RUN: nothing is sent and nothing is spent.",
		`  caller model:       ${p.models.caller} (EVAL_CALLER_MODEL)`,
		`  judge model:        ${p.models.judge} (EVAL_JUDGE_MODEL)`,
		`  receptionist model: ${p.models.receptionist} (LLM_MODEL); reply checks: ${p.models.reply_judge}`,
		`  budget:             ${args.max_usd === undefined ? "none given (a live run needs --max-usd)" : `$${args.max_usd} (--max-usd); the run stops before any request that could take spending past it`}`,
		`  size:               ${size}`,
		`  prices:             evals/model_prices.yaml, taken ${prices.taken} (from the claude-api skill, not the provider's bill)`,
		`  caller and judge API: ${p.eval_origin}`,
		...(p.eval_origin_overridden
			? [
					`  WARNING: the caller's and judge's requests, with the API key, go to ${p.eval_origin} (--base-url), not the provider's official API origin.`,
				]
			: []),
		"  NOTE (docs/limitations.md, CORE-1): the receptionist's own adapters (its model adapter",
		"  and the reply checks' adapter) send no sampling parameter since the model-edge fix, and",
		"  set thinking, effort and max_tokens per model from the provider's reference. That request",
		"  shape has never been sent to the real API, so this run is also its first check. A refused",
		"  request takes the fallback path: the receptionist offers to take a message, and a refused",
		"  reply check fails closed (the caller confirms on the keypad instead of by voice); the",
		"  report then measures those paths, not the receptionist.",
		"",
	].join("\n");
}

function shapeLine(s: RequestShape, prices: PriceTable): string {
	const worst = worstCaseUsd(prices, {
		model: s.model,
		max_input_tokens: s.max_input_tokens,
		max_output_tokens: s.max_tokens,
	});
	return `model=${s.model} parameters=[${s.parameters.join(", ")}] max_tokens=${s.max_tokens} thinking=${s.thinking} effort=${s.effort} output=${s.output_format} system_blocks=${s.system_blocks} cache_breakpoints=${s.cache_breakpoints} messages=${s.messages} max_input_tokens<=${s.max_input_tokens} worst_case=$${worst.toFixed(4)}`;
}

async function printDryRun(
	ctx: EvalCallersContext,
	p: LiveReady,
	prices: PriceTable,
	scenarios: Scenario[],
	seed: number,
): Promise<number> {
	const first = scenarios[0];
	if (first === undefined) {
		ctx.stderr("eval:callers: no scenario to dry-run\n");
		return 2;
	}
	const result = await dryRun({
		scenario: first,
		seed,
		demo: loadDemoBusiness(),
		rubric: loadRubric(RUBRIC_PATH),
		caller: p.caller,
		judge: p.judge,
		models: p.models,
		prices,
	});
	const lines = [
		`Requests for scenario ${result.scenario} (seed ${result.seed}), built as a live run would build them and NOT sent. The conversation is the stand-ins'; a real one differs in length.`,
		...result.caller.map((s, i) => `caller #${i + 1}: ${shapeLine(s, prices)}`),
		...result.judge.map((s, i) => `judge #${i + 1}: ${shapeLine(s, prices)}`),
		...result.receptionist.map(
			(r, i) =>
				`receptionist #${i + 1}: model=${r.model} port_fields=[${r.port_fields.join(", ")}] max_output_tokens=${r.max_output_tokens} messages=${r.messages} tools=${r.tools} max_input_tokens<=${r.max_input_tokens}${r.temperature_set ? " temperature=SET (CORE-1: the provider is documented to reject it)" : ""} (the provider body is built inside src/adapters/llm)`,
		),
		`reply checks: ${result.reply_checks} (model ${p.models.reply_judge}; each charged at its worst case in a live run; together up to $${result.reply_checks_usd.toFixed(4)})`,
		`worst case of these requests together: $${result.worst_case_usd.toFixed(4)} (every prompt token at the cache-write rate, all of max_tokens used)`,
		"",
	];
	ctx.stdout(lines.join("\n"));
	return 0;
}

if (isDirectRun(import.meta.url)) {
	process.exitCode = await runEvalCallersCli({
		argv: process.argv.slice(2),
		env: process.env,
		stdout: (text) => {
			process.stdout.write(text);
		},
		stderr: (text) => {
			process.stderr.write(text);
		},
	});
}
