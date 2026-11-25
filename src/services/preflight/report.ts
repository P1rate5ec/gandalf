import { z } from "zod";

/*
 * `pnpm preflight` (the operations layer's pre-call check): the shape of one result line, the
 * versioned report and the exit code. Pure: nothing here reads the environment, a file or
 * the database.
 *
 * A result never carries a value of a variable, a connection string, a host, a token, a phone
 * number or a caller's data. Its `message` is a fixed sentence chosen by its `code`; what varies
 * (names of variables, paths inside the repository, counts, problem codes) goes in `details`.
 */

/** 2: the `skipped` status, `generated_at` may be null, the summary's not-checked fields. */
export const PREFLIGHT_REPORT_VERSION = 2;

/**
 * `skipped`: not applicable by design, with a fixed reason (the embedded database is not
 * opened). `unknown`: applicable, and it could not be determined (timed out, threw, unprovable).
 */
export const CHECK_STATUSES = [
	"pass",
	"warn",
	"fail",
	"skipped",
	"unknown",
] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/** Every line of a run, in the order it is printed. */
export const CHECK_IDS = [
	"env.brain",
	"env.model",
	"env.carrier",
	"env.delivery",
	"database.target",
	"database.reachable",
	"database.schema",
	"database.role",
	"database.clock",
	"spool.directory",
	"spool.lock",
	"spool.breakers",
	"spool.pending",
	"config.business",
	"config.facts",
	"config.appointments",
	"gate.last_run",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

/** "live": about to take a real call. The embedded database and gating facts then fail. */
export const PREFLIGHT_MODES = ["default", "live"] as const;
export type PreflightMode = (typeof PREFLIGHT_MODES)[number];

export type DetailValue = string | number | boolean | readonly string[];

export interface CheckResult {
	readonly id: CheckId;
	readonly status: CheckStatus;
	/** A fixed lower_snake_case word for the outcome. */
	readonly code: string;
	/** A fixed sentence; never built from input. */
	readonly message: string;
	readonly details?: Readonly<Record<string, DetailValue>>;
	/** Where the runbook says what to do. */
	readonly runbook?: string;
}

const CODE = /^[a-z][a-z0-9_]{0,63}$/;
/** Printable ASCII on one line, at most 200 characters. */
const PRINTABLE = /^[\x20-\x7e]{0,200}$/;
export const WITHHELD = "[withheld]";

/** One line of printable ASCII of any length: the shape a fixed sentence must still have. */
const ONE_LINE = /^[\x20-\x7e]*$/;

const printable = (text: string, fixed: readonly string[]): string =>
	PRINTABLE.test(text) || (fixed.includes(text) && ONE_LINE.test(text))
		? text
		: WITHHELD;

/**
 * Builds a result. A detail string that could add a line or a control sequence to the output,
 * or is too long to be a name, is replaced by "[withheld]". This is not what keeps secrets
 * out: the checks pass names and counts only. It keeps a hostile name from forging a line.
 * `fixed` lists whole strings the caller knows to be the code's own fixed text: one of those
 * is let through whatever its length (by identity, never by a longer limit).
 */
export function result(
	id: CheckId,
	status: CheckStatus,
	code: string,
	message: string,
	extra: {
		readonly details?: Readonly<Record<string, DetailValue>>;
		readonly runbook?: string;
		readonly fixed?: readonly string[];
	} = {},
): CheckResult {
	const fixed = extra.fixed ?? [];
	if (!CODE.test(code))
		throw new Error("preflight: a result code must be a word");
	const details =
		extra.details === undefined
			? undefined
			: Object.fromEntries(
					Object.entries(extra.details).map(([key, value]) => [
						key,
						typeof value === "string"
							? printable(value, fixed)
							: Array.isArray(value)
								? value.map((item) => printable(String(item), fixed))
								: (value as number | boolean),
					]),
				);
	return {
		id,
		status,
		code,
		message,
		...(details === undefined ? {} : { details }),
		...(extra.runbook === undefined ? {} : { runbook: extra.runbook }),
	};
}

/**
 * 0: every line is pass, warn or (by default) skipped, and there is at least one line. 1: any
 * fail; any `unknown`, in both modes, because a check that could not be determined proves
 * nothing; before a real call (`live`) a `skipped` line too.
 */
export function exitCodeFor(
	results: readonly CheckResult[],
	mode: PreflightMode,
): 0 | 1 {
	if (results.length === 0) return 1;
	for (const item of results) {
		if (item.status === "fail") return 1;
		if (item.status === "unknown") return 1;
		if (item.status === "skipped" && mode === "live") return 1;
		if (!CHECK_STATUSES.includes(item.status)) return 1;
	}
	return 0;
}

const detailValue = z.union([
	z.string(),
	z.number(),
	z.boolean(),
	z.array(z.string()),
]);

export const preflightReportSchema = z.strictObject({
	version: z.literal(PREFLIGHT_REPORT_VERSION),
	mode: z.enum(PREFLIGHT_MODES),
	/** UTC; null when the clock could not be read (the lines are still reported). */
	generated_at: z.iso.datetime().nullable(),
	checks: z.array(
		z.strictObject({
			id: z.enum(CHECK_IDS),
			status: z.enum(CHECK_STATUSES),
			code: z.string().regex(CODE),
			message: z.string().min(1),
			details: z.record(z.string(), detailValue).optional(),
			runbook: z.string().min(1).optional(),
		}),
	),
	summary: z.strictObject({
		pass: z.number().int().nonnegative(),
		warn: z.number().int().nonnegative(),
		fail: z.number().int().nonnegative(),
		skipped: z.number().int().nonnegative(),
		unknown: z.number().int().nonnegative(),
		/** skipped plus unknown, and the distinct codes that say why. */
		not_checked: z.number().int().nonnegative(),
		not_checked_reasons: z.array(z.string().regex(CODE)),
		ok: z.boolean(),
		exit_code: z.union([z.literal(0), z.literal(1)]),
	}),
});
export type PreflightReport = z.infer<typeof preflightReportSchema>;

export function buildReport(
	results: readonly CheckResult[],
	mode: PreflightMode,
	at: Date | undefined,
): PreflightReport {
	const notChecked = results.filter(
		(item) => item.status === "skipped" || item.status === "unknown",
	);
	const count = (status: CheckStatus) =>
		results.filter((item) => item.status === status).length;
	const exit_code = exitCodeFor(results, mode);
	return {
		version: PREFLIGHT_REPORT_VERSION,
		mode,
		generated_at:
			at === undefined || Number.isNaN(at.getTime()) ? null : at.toISOString(),
		checks: results.map((item) => ({
			id: item.id,
			status: item.status,
			code: item.code,
			message: item.message,
			...(item.details === undefined
				? {}
				: {
						details: Object.fromEntries(
							Object.entries(item.details).map(([key, value]) => [
								key,
								typeof value === "object" ? [...value] : value,
							]),
						),
					}),
			...(item.runbook === undefined ? {} : { runbook: item.runbook }),
		})),
		summary: {
			pass: count("pass"),
			warn: count("warn"),
			fail: count("fail"),
			skipped: count("skipped"),
			unknown: count("unknown"),
			not_checked: notChecked.length,
			not_checked_reasons: [...new Set(notChecked.map((item) => item.code))],
			ok: exit_code === 0,
			exit_code,
		},
	};
}

function renderDetails(details: PreflightReport["checks"][number]["details"]) {
	if (details === undefined) return "";
	const parts = Object.entries(details).map(
		([key, value]) =>
			`${key}=${Array.isArray(value) ? value.join(",") : String(value)}`,
	);
	return parts.length === 0 ? "" : ` [${parts.join(" ")}]`;
}

/** The lines a person reads: a heading, one line per check, the summary. */
export function renderText(report: PreflightReport): string {
	const lines = [`preflight: pre-call check, mode ${report.mode}`];
	for (const check of report.checks) {
		const pointer =
			check.runbook === undefined ? "" : ` (see ${check.runbook})`;
		lines.push(
			`${check.status.padEnd(8)} ${check.id.padEnd(20)} ${check.message}${renderDetails(check.details)}${pointer}`,
		);
	}
	const s = report.summary;
	// Never a bare "ok" while a line was not checked: how many, and why.
	const why =
		s.not_checked === 0
			? ""
			: `${s.ok ? ", but " : ", "}${s.not_checked} not checked (${s.not_checked_reasons.join(", ")})${s.ok ? "; use --for live before a real call" : ""}`;
	lines.push(
		`preflight: ${s.pass} pass, ${s.warn} warn, ${s.fail} fail, ${s.skipped} skipped, ${s.unknown} unknown: ${s.ok ? "ok" : "NOT ok"}${why} (exit ${s.exit_code})`,
	);
	return `${lines.join("\n")}\n`;
}

/** What `--json` prints when the command itself could not run (exit 3): the class only. */
export const preflightCrashSchema = z.strictObject({
	version: z.literal(PREFLIGHT_REPORT_VERSION),
	error: z.literal("could_not_run"),
	class: z.string().min(1),
});
export type PreflightCrash = z.infer<typeof preflightCrashSchema>;

export function crashDocument(errorClass: string): PreflightCrash {
	return {
		version: PREFLIGHT_REPORT_VERSION,
		error: "could_not_run",
		class: printable(errorClass, []),
	};
}
