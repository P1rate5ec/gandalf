/**
 * Conversation simulator (T-14).
 * Usage: tsx src/cli/sim.ts <fixture.yaml | --all> [fixtures_dir]
 * Prints each fixture's transcript, the records it created, failures, and the brain
 * latency distribution. Exit code 1 when any fixture fails.
 */
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describeFailure } from "../db/describe_failure.js";
import { loadFixture } from "../simulator/fixture_schema.js";
import { type FixtureRun, runFixture } from "../simulator/runner.js";

const DEFAULT_DIR = "tests/e2e/fixtures";

function write(line = ""): void {
	process.stdout.write(`${line}\n`);
}

function percentile(sorted: number[], p: number): number {
	if (sorted.length === 0) return Number.NaN;
	const index = Math.min(
		sorted.length - 1,
		Math.ceil((p / 100) * sorted.length) - 1,
	);
	return sorted[Math.max(0, index)] ?? Number.NaN;
}

function distribution(label: string, values: number[]): string {
	const sorted = [...values].sort((a, b) => a - b);
	const fmt = (n: number) => (Number.isNaN(n) ? "-" : n.toFixed(2));
	return `${label}: n=${sorted.length} min=${fmt(sorted[0] ?? Number.NaN)} p50=${fmt(percentile(sorted, 50))} p95=${fmt(percentile(sorted, 95))} max=${fmt(sorted.at(-1) ?? Number.NaN)} ms`;
}

function printRun(name: string, run: FixtureRun): void {
	write(`=== ${name} ===`);
	for (const line of run.transcript) {
		const who = line.who.padEnd(9);
		write(`  ${who} ${line.text}`);
	}
	if (run.summary !== undefined) {
		const s = run.summary;
		write(
			`  records: end_reason=${s.end_reason} contact=${s.contact_id ?? "none"} leads=${s.lead_ids.length} appointments=${s.appointment_ids.length} tasks=${s.task_ids.length} product_requests=${s.product_request_ids.length} urgent=${s.is_urgent}`,
		);
	}
	write(run.failures.length === 0 ? "  PASS" : "  FAIL");
	for (const failure of run.failures) write(`    - ${failure}`);
	write();
}

async function main(): Promise<void> {
	const [target, dirArg] = process.argv.slice(2);
	if (target === undefined) {
		process.stderr.write(
			"usage: tsx src/cli/sim.ts <fixture.yaml | --all> [fixtures_dir]\n",
		);
		process.exitCode = 2;
		return;
	}
	const paths =
		target === "--all"
			? readdirSync(resolve(dirArg ?? DEFAULT_DIR))
					.filter((f) => f.endsWith(".yaml"))
					.sort()
					.map((f) => join(resolve(dirArg ?? DEFAULT_DIR), f))
			: [resolve(target)];
	// R-22: all four recorded brain timings (null values, e.g. no model call, are skipped).
	const timings = {
		llm_ttft_ms: [] as number[],
		first_sentence_ms: [] as number[],
		tool_ms: [] as number[],
		total_ms: [] as number[],
	};
	let failed = 0;
	for (const path of paths) {
		let name = path;
		try {
			const fixture = loadFixture(path);
			name = fixture.name;
			const run = await runFixture(fixture);
			printRun(name, run);
			for (const m of run.metrics) {
				if (m.llm_ttft_ms !== null) timings.llm_ttft_ms.push(m.llm_ttft_ms);
				if (m.first_sentence_ms !== null)
					timings.first_sentence_ms.push(m.first_sentence_ms);
				timings.tool_ms.push(m.tool_ms);
				timings.total_ms.push(m.total_ms);
			}
			if (run.failures.length > 0) failed++;
		} catch (error) {
			failed++;
			write(`=== ${name} ===`);
			// DR-1: class and code or reason only; a message can carry seeded details.
			write(`  FAIL: ${describeFailure(error)}`);
			write();
		}
	}
	write(`fixtures: ${paths.length - failed} passed, ${failed} failed`);
	for (const [label, values] of Object.entries(timings))
		write(distribution(label, values));
	write(
		"note: these timings measure the brain only (session, guard, tools, database) with a scripted model; they include no speech recognition, speech synthesis, network or real model latency.",
	);
	if (failed > 0) process.exitCode = 1;
}

await main();
