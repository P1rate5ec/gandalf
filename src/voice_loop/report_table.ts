import {
	type Check,
	METRIC_NAMES,
	type ModelKind,
	NOT_JUDGED,
	type VoiceLoopReport,
} from "./latency_report.js";

/** The run report as a short table for a person (latency_report.ts builds it; the JSON is the record). */

const ms = (value: number | null): string =>
	value === null ? "-" : value.toFixed(1);
const counts = (record: Record<string, number>): string =>
	Object.entries(record)
		.map(([name, n]) => `${name} ${n}`)
		.join(", ") || "none";

/** A short table for a person; the JSON report is the record. */
export function renderTable(report: VoiceLoopReport): string {
	const lines: string[] = [];
	for (const notice of report.notices) lines.push(`NOTE ${notice}`);
	const limited =
		report.calls.call_limited === 0
			? ""
			: `, not played: call limit reached ${report.calls.call_limited}`;
	const cut =
		report.calls.cut_short === 0 ? "" : `, cut short ${report.calls.cut_short}`;
	lines.push(
		`calls ${report.calls.total} (completed ${report.calls.completed}, failed ${report.calls.failed}${limited}${cut}); turns ${report.turns.total} (caller input ${report.turns.input}, greeting ${report.turns.greeting}, transfer result ${report.turns.transfer_result})`,
	);
	lines.push(
		`${"metric (caller-input turns)".padEnd(28)}${["count", "p50", "p95", "max"].map((h) => h.padStart(10)).join("")}`,
	);
	for (const name of METRIC_NAMES) {
		const m = report.metrics[name];
		lines.push(
			`${name.padEnd(28)}${[String(m.count), ms(m.p50), ms(m.p95), ms(m.max)].map((cell) => cell.padStart(10)).join("")}`,
		);
	}
	lines.push(
		`barge-ins ${report.barge_ins.total}: ${counts(report.barge_ins.outcomes)}; hang-ups mid-turn ${report.hangups.mid_turn} of ${report.hangups.total}; false interruptions ${report.false_interruptions}`,
	);
	const r = report.read_backs;
	const d = report.distortions;
	lines.push(
		`read-backs checked ${r.checked}: digit errors ${r.digit_errors}, right first time ${r.right_first_time}, recovered ${r.recovered}, unrecovered ${r.unrecovered}; distortions applied ${d.total}: ${counts(d.by_kind)}; skipped ${d.skipped}: ${counts(d.skipped_by_kind)}`,
	);
	lines.push(
		`contract errors ${report.contract_errors.total}: ${counts(report.contract_errors.by_reason)}`,
	);
	for (const check of report.verdict.checks)
		lines.push(checkLine(check, report));
	lines.push(
		`verdict: ${report.verdict.pass ? "PASS" : "FAIL"} (${MODEL_WORDS[report.verdict.model_kind]}${notJudgedWords(report)})`,
	);
	return `${lines.join("\n")}\n`;
}

const MODEL_WORDS: Readonly<Record<ModelKind, string>> = {
	scripted: "scripted model",
	live: "live model, as declared",
	undeclared: "model not declared",
};

/** What the verdict did not judge, so that a PASS is never read as covering it. */
function notJudgedWords(report: VoiceLoopReport): string {
	const left = report.verdict.checks.filter((c) => c.result === "not_judged");
	// A total the plan asked nothing of: "0 of 0", which is not judged and never a pass.
	const totals = left.filter((c) => c.limit_is === "at_least");
	const bars = left.filter((c) => c.limit_is !== "at_least");
	const unplanned =
		totals.length === 0
			? ""
			: `; not in the plan: ${totals.map((c) => c.name).join(", ")}`;
	if (bars.length === 0) return unplanned;
	if (bars.every((c) => c.not_judged_because === NOT_JUDGED.scripted))
		return `; latency not judged: ${NOT_JUDGED.scripted}${unplanned}`;
	return `; not judged: ${bars.map((c) => c.name).join(", ")}${unplanned}`;
}

function checkLine(check: Check, report: VoiceLoopReport): string {
	const head = `${check.result.toUpperCase().padEnd(7)} ${check.name}: observed `;
	if (check.limit_is === "at_least")
		return `${head}${check.observed}, limit at least ${check.limit}${
			check.not_judged_because === undefined
				? ""
				: ` (not judged: ${check.not_judged_because})`
		}`;
	if (check.count === undefined)
		return `${head}${check.observed}, limit at most ${check.limit}${
			check.scripts === undefined
				? ""
				: ` (${Object.entries(check.scripts)
						.map(([name, n]) => `${name} ${n}`)
						.join(", ")})`
		}`;
	const few =
		check.count > 0 && check.count < report.min_samples
			? ` (fewer than the ${report.min_samples} required)`
			: "";
	const observed =
		check.observed === null
			? "nothing"
			: `${ms(check.observed)} over ${check.count} sample(s)${few}`;
	const why =
		check.not_judged_because === undefined
			? ""
			: ` (not judged: ${check.not_judged_because})`;
	return `${head}${observed}, limit under ${check.limit}${why}`;
}
