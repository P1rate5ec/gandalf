/**
 * Judge validation, with no model and no key: how well did a binary judge's verdicts match
 * human labels, per failure mode, and may it gate? The verdicts come from a judge run made
 * elsewhere.
 *
 * Usage: tsx src/cli/judge_validation.ts --labels FILE --verdicts FILE --require MODE,MODE [--json]
 *
 * Exit: 0 every required mode may gate; 1 a required mode may not; 2 bad input, or no mode
 * required (a gate that requires nothing would pass any judge). A mode that is not required is
 * reported and never changes the exit code.
 */
import { readFileSync } from "node:fs";
import { parseArgs as parseNodeArgs } from "node:util";
import {
	type BinaryVerdict,
	type Confusion,
	FAILURE_MODES,
	type Gate,
	parseLabels,
	validateJudge,
} from "../evals/binary_judges.js";
import { isDirectRun } from "./open_database.js";

const USAGE =
	"usage: tsx src/cli/judge_validation.ts --labels FILE --verdicts FILE --require MODE,MODE [--json]";

const MODE_IDS = FAILURE_MODES.map((m) => m.id);

export interface Args {
	labels: string;
	verdicts: string;
	require: string[];
	json: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
	const { values } = parseNodeArgs({
		args: [...argv],
		strict: true,
		allowPositionals: false,
		options: {
			labels: { type: "string" },
			verdicts: { type: "string" },
			require: { type: "string" },
			json: { type: "boolean", default: false },
		},
	});
	const { labels, verdicts, json } = values;
	if (!labels || !verdicts)
		throw new Error("--labels and --verdicts are both needed");
	const required =
		values.require === undefined
			? []
			: values.require.split(",").map((m) => m.trim());
	// An empty name would ask for nothing and so pass.
	if (required.includes("")) throw new Error("--require names an empty mode");
	return { labels, verdicts, require: required, json: json === true };
}

const VERDICT_FIELDS = "failed,failure_mode,item_id";

/** Exactly the three fields, of their types, naming a known mode. */
function isVerdict(row: unknown): row is BinaryVerdict {
	if (row === null || typeof row !== "object") return false;
	const { item_id, failure_mode, failed } = row as Record<string, unknown>;
	return (
		Object.keys(row).sort().join() === VERDICT_FIELDS &&
		typeof item_id === "string" &&
		item_id.trim() !== "" &&
		typeof failure_mode === "string" &&
		MODE_IDS.includes(failure_mode) &&
		typeof failed === "boolean"
	);
}

/** A judge's answers as a JSON array, one per item and mode; anything else is refused. */
export function parseVerdicts(text: string): BinaryVerdict[] {
	const rows: unknown = JSON.parse(text);
	if (!Array.isArray(rows)) throw new Error("not an array of verdicts");
	const seen = new Set<string>();
	return rows.map((row: unknown, index) => {
		if (!isVerdict(row))
			throw new Error(
				`entry ${index} is not exactly {item_id, failure_mode (a known mode), failed (true or false)}`,
			);
		const key = JSON.stringify([row.item_id, row.failure_mode]);
		if (seen.has(key))
			throw new Error(`${row.item_id} (${row.failure_mode}) has two verdicts`);
		seen.add(key);
		return {
			item_id: row.item_id,
			failure_mode: row.failure_mode,
			failed: row.failed,
		};
	});
}

export interface ModeResult {
	failure_mode: string;
	dev: Confusion;
	test: Confusion;
	gate: Gate;
}

export interface ValidationResult {
	exitCode: 0 | 1 | 2;
	lines: string[];
	report: { modes: ModeResult[]; error?: string };
}

const refused = (error: string): ValidationResult => ({
	exitCode: 2,
	lines: [`judge validation: ${error}`],
	report: { modes: [], error },
});

const reasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** Rounded down to a tenth, so a rate under a bar is never shown as reaching it. */
const rate = (value: number | null): string =>
	value === null ? "n/a" : `${Math.floor(value * 1000 + 1e-9) / 10}%`;

const counts = (c: Confusion): string =>
	`TPR ${rate(c.tpr)} TNR ${rate(c.tnr)} (tp ${c.tp}, fn ${c.fn}, tn ${c.tn}, fp ${c.fp}, unjudged ${c.unjudged.length})`;

function linesOf(m: ModeResult): string[] {
	const decision = m.gate.ok
		? "may gate"
		: `may not gate: ${m.gate.reasons.join("; ")}`;
	return [
		`${m.failure_mode}: ${decision} | test ${counts(m.test)}`,
		`  dev ${counts(m.dev)}`,
	];
}

export function runValidation(input: {
	labelsText: string;
	verdictsText: string;
	require: readonly string[];
}): ValidationResult {
	if (input.require.length === 0)
		return refused(
			"a gate must name the failure modes it requires (--require MODE,MODE)",
		);
	const unknown = input.require.filter((m) => !MODE_IDS.includes(m));
	if (unknown.length > 0)
		return refused(`unknown mode(s) in --require: ${unknown.join(", ")}`);
	let part = "label file";
	try {
		const labels = parseLabels(input.labelsText);
		part = "verdicts file";
		const verdicts = parseVerdicts(input.verdictsText);
		part = "labels";
		const modes = MODE_IDS.filter((id) =>
			labels.some((l) => l.failure_mode === id),
		).map((failure_mode) => ({
			failure_mode,
			...validateJudge(labels, verdicts, failure_mode),
		}));
		// A required mode nobody labelled has shown nothing, so it may not gate.
		const unlabelled = input.require.filter(
			(id) => !modes.some((m) => m.failure_mode === id),
		);
		const passes = input.require.every((id) =>
			modes.some((m) => m.failure_mode === id && m.gate.ok),
		);
		return {
			exitCode: passes ? 0 : 1,
			lines: [
				...modes.flatMap(linesOf),
				...unlabelled.map((id) => `${id}: may not gate: it has no labels`),
			],
			report: { modes },
		};
	} catch (error) {
		return refused(`${part}: ${reasonOf(error)}`);
	}
}

export interface Io {
	readFile(path: string): string;
	out(line: string): void;
}

const PROCESS_IO: Io = {
	readFile: (path) => readFileSync(path, "utf8"),
	out: (line) => {
		process.stdout.write(`${line}\n`);
	},
};

export function main(argv: readonly string[], io: Io = PROCESS_IO): number {
	let args: Args;
	try {
		args = parseArgs(argv);
	} catch (error) {
		io.out(`judge validation: ${reasonOf(error)}`);
		io.out(USAGE);
		return 2;
	}
	const texts: string[] = [];
	for (const path of [args.labels, args.verdicts])
		try {
			texts.push(io.readFile(path));
		} catch {
			io.out(`judge validation: cannot read ${path}`);
			return 2;
		}
	const [labelsText = "", verdictsText = ""] = texts;
	const result = runValidation({
		labelsText,
		verdictsText,
		require: args.require,
	});
	if (args.json) io.out(JSON.stringify(result.report, null, 2));
	else for (const line of result.lines) io.out(line);
	return result.exitCode;
}

if (isDirectRun(import.meta.url))
	process.exitCode = main(process.argv.slice(2));
