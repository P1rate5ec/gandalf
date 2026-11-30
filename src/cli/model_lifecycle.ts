/**
 * The model lifecycle command: fails when a model the code depends on is retired, or near it
 * without a recorded passing run of its successor. Reads two committed files; calls no model.
 *
 * Usage: tsx src/cli/model_lifecycle.ts [--lifecycle FILE] [--runs FILE]
 *
 * Exit: 0 nothing fails (warnings allowed); 1 something fails; 2 a file that cannot be read or
 * is not valid, or bad arguments.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
	capabilitiesOf,
	knownModelIds as tableModelIds,
} from "../adapters/llm/anthropic_models.js";
import { DEFAULT_REPLY_JUDGE_MODEL } from "../adapters/reply_judge/port.js";
import { EVAL_DEFAULT_MODELS } from "../config/env.js";
import {
	checkLifecycle,
	parseLifecycle,
	parseRegressionRuns,
} from "../ops/model_lifecycle.js";
import { isDirectRun } from "./open_database.js";
import { OWNER_CHEAP_MODEL, OWNER_MODEL } from "./owner_models.js";
import { runCli } from "./run_cli.js";

const DEFAULT_LIFECYCLE = "config/models/lifecycle.yaml";
const DEFAULT_RUNS = "config/models/regression_runs.yaml";
const NAME = "models:lifecycle";

/** Every model id the code can send a request to, a provider's fallback targets included. */
export function knownModelIds(): string[] {
	const table = tableModelIds();
	return [
		...new Set<string>([
			...table,
			...table.flatMap((id) => capabilitiesOf(id).capabilities.fallback_models),
			OWNER_MODEL,
			OWNER_CHEAP_MODEL,
			...Object.values(EVAL_DEFAULT_MODELS),
			DEFAULT_REPLY_JUDGE_MODEL,
		]),
	].sort();
}

export interface ModelLifecycleContext {
	readFile(path: string): string;
	now(): Date;
	stdout(text: string): void;
	stderr(text: string): void;
}

export function run(
	argv: readonly string[],
	ctx: ModelLifecycleContext,
): number {
	const known = knownModelIds();
	let result: ReturnType<typeof checkLifecycle>;
	// The receptionist's model is LLM_MODEL, with no default: until an entry names it, nothing
	// here can fail on its retirement, so every run says so.
	let receptionistNamed: boolean;
	try {
		const { values } = parseArgs({
			args: [...argv],
			strict: true,
			allowPositionals: false,
			options: {
				lifecycle: { type: "string", default: DEFAULT_LIFECYCLE },
				runs: { type: "string", default: DEFAULT_RUNS },
			},
		});
		const lifecycle = parseLifecycle(ctx.readFile(values.lifecycle));
		receptionistNamed = Object.values(lifecycle.models).some((m) =>
			m.roles.includes("receptionist"),
		);
		result = checkLifecycle(
			lifecycle,
			parseRegressionRuns(ctx.readFile(values.runs)),
			known,
			ctx.now(),
		);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		ctx.stderr(`${NAME}: ${why.split("\n")[0]}\n`);
		return 2;
	}
	const findings = receptionistNamed
		? result.findings
		: [
				{
					model: "*",
					level: "warn" as const,
					reason:
						"receptionist_not_pinned: no entry holds the receptionist role, so its model's retirement is not checked",
				},
				...result.findings,
			];
	for (const f of findings)
		ctx.stdout(`${f.level.toUpperCase()} ${f.model} ${f.reason}\n`);
	const fails = findings.filter((f) => f.level === "fail").length;
	ctx.stdout(
		`${NAME}: ${result.ok ? "ok" : "not ok"}: ${fails} failure(s), ${findings.length - fails} warning(s), ${known.length} model(s) known to the code\n`,
	);
	return result.ok ? 0 : 1;
}

async function main(): Promise<void> {
	process.exitCode = run(process.argv.slice(2), {
		readFile: (path) => readFileSync(path, "utf8"),
		now: () => new Date(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
}

if (isDirectRun(import.meta.url)) await runCli(NAME, main);
