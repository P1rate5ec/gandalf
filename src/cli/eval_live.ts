/**
 * `pnpm eval:live`: the conversation fixtures' CALLER scripts and end-state expectations,
 * run against a REAL model instead of the scripted one.
 *
 * NEVER RUN LIVE. No model key exists on the machine this was written on. Everything here
 * is proven only with a scripted model injected in place of the real one (tests prove the
 * wiring, not model behaviour). Treat the first live run as untested.
 *
 * Reading the result:
 * - Pass criteria: end reason, records, audit events, spool records, the exclusion checks
 *   (spoken_excludes, llm_requests_exclude) and "the session did not throw".
 * - Informational only: spoken_includes and llm_calls, because they are tied to the exact
 *   wording and the exact number of model calls of the scripted model.
 * - Skipped: fixtures whose model script injects a provider failure (an `error` step),
 *   which a working real model cannot reproduce.
 *
 * Without a configured provider it prints "not run: no model provider configured" and
 * exits 2 (distinct from 1, a failed evaluation). It spends real model tokens.
 */
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LlmClient, LlmRequest } from "../adapters/llm/port.js";
import { ScriptedLlmClient } from "../adapters/llm/scripted.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { describeFailure } from "../db/describe_failure.js";
import { loadFixture } from "../simulator/fixture_schema.js";
import { runFixture } from "../simulator/runner.js";
import { describeMissing, resolveLiveModel } from "./live_model.js";
import { isDirectRun } from "./open_database.js";

const DEFAULT_DIR = "tests/e2e/fixtures";
const INFORMATIONAL_PREFIXES = ["spoken_includes:", "llm_calls:"] as const;

/** Passes requests through to the real model and records them where the expectations look for them. */
class RecordingLiveClient extends ScriptedLlmClient {
	constructor(private readonly real: LlmClient) {
		super([]);
	}

	override stream(request: LlmRequest, signal: AbortSignal) {
		(this.requests as LlmRequest[]).push(structuredClone(request));
		return this.real.stream(request, signal);
	}
}

export interface EvalLiveContext {
	fixtures_dir: string;
	/** A model client per fixture. */
	llm: () => LlmClient;
	/** K-04: the reply judge, used by every fixture in place of its scripted one. */
	reply_judge: ReplyJudge;
	reply_judge_timeout_ms: number;
	stdout(text: string): void;
	stderr(text: string): void;
}

type Outcome = "PASS" | "FAIL" | "SKIP";

interface Row {
	name: string;
	outcome: Outcome;
	hard: string[];
	informational: string[];
	note?: string;
}

const isInformational = (failure: string): boolean =>
	INFORMATIONAL_PREFIXES.some((prefix) => failure.startsWith(prefix));

async function evaluateOne(path: string, ctx: EvalLiveContext): Promise<Row> {
	let name = path;
	try {
		const fixture = loadFixture(path);
		name = fixture.name;
		if (fixture.model.some((step) => "error" in step)) {
			return {
				name,
				outcome: "SKIP",
				hard: [],
				informational: [],
				note: "needs a scripted provider failure",
			};
		}
		const run = await runFixture(fixture, {
			model: new RecordingLiveClient(ctx.llm()),
			reply_judge: ctx.reply_judge,
			reply_judge_timeout_ms: ctx.reply_judge_timeout_ms,
		});
		const hard = run.failures.filter((f) => !isInformational(f));
		const informational = run.failures.filter(isInformational);
		return {
			name,
			outcome: hard.length === 0 ? "PASS" : "FAIL",
			hard,
			informational,
		};
	} catch (error) {
		return {
			name,
			outcome: "FAIL",
			// DR-1: class and code or reason only; a message can carry seeded details.
			hard: [`evaluation threw: ${describeFailure(error)}`],
			informational: [],
		};
	}
}

/** Runs every fixture in the directory. Returns 0 when none failed, 1 otherwise. */
export async function runEvalLive(ctx: EvalLiveContext): Promise<number> {
	const dir = resolve(ctx.fixtures_dir);
	const paths = readdirSync(dir)
		.filter((f) => f.endsWith(".yaml"))
		.sort()
		.map((f) => join(dir, f));
	const rows: Row[] = [];
	for (const path of paths) {
		const row = await evaluateOne(path, ctx);
		rows.push(row);
		ctx.stdout(`${row.outcome.padEnd(5)} ${row.name}`);
		ctx.stdout(row.note === undefined ? "\n" : ` (${row.note})\n`);
		for (const failure of row.hard) ctx.stdout(`        - ${failure}\n`);
		for (const note of row.informational)
			ctx.stdout(`        ~ informational: ${note}\n`);
	}
	const count = (outcome: Outcome): number =>
		rows.filter((r) => r.outcome === outcome).length;
	const informational = rows.reduce((n, r) => n + r.informational.length, 0);
	ctx.stdout(
		`\nfixtures: ${count("PASS")} passed, ${count("FAIL")} failed, ${count("SKIP")} skipped; ${informational} informational wording/count difference(s) not counted\n`,
	);
	return count("FAIL") > 0 ? 1 : 0;
}

export interface EvalLiveCliContext {
	env: Readonly<Record<string, string | undefined>>;
	fixtures_dir?: string;
	stdout(text: string): void;
	stderr(text: string): void;
}

/** Entry point: exit 2 = not run (no provider), 1 = a fixture failed, 0 = all passed. */
export async function runEvalLiveCli(ctx: EvalLiveCliContext): Promise<number> {
	const model = resolveLiveModel(ctx.env);
	if (!model.ok) {
		ctx.stdout(`eval:live: ${describeMissing(model.missing)}\n`);
		return 2;
	}
	ctx.stdout(
		`eval:live: running fixtures against the live ${model.provider} model (spends real tokens).\n`,
	);
	return runEvalLive({
		fixtures_dir: ctx.fixtures_dir ?? DEFAULT_DIR,
		llm: () => model.client,
		reply_judge: model.reply_judge,
		reply_judge_timeout_ms: model.reply_judge_timeout_ms,
		stdout: ctx.stdout,
		stderr: ctx.stderr,
	});
}

if (isDirectRun(import.meta.url)) {
	process.exitCode = await runEvalLiveCli({
		env: process.env,
		stdout: (text) => {
			process.stdout.write(text);
		},
		stderr: (text) => {
			process.stderr.write(text);
		},
	});
}
