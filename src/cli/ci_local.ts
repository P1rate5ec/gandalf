/**
 * `pnpm ci:local`: a local stand-in for the hosted CI workflow (.github/workflows/ci.yml).
 *
 * The commands are DERIVED from the workflow file, never listed here by hand: each job's
 * `run:` lines are run in order, except the steps that only prepare a fresh hosted runner,
 * which are skipped by an explicit rule (HOSTED_ACTIONS, SETUP_RULES) with a recorded
 * reason. The derivation fails closed: a key the real workflow does not use, a step that
 * is neither runnable nor wholly covered by a rule, a run line that is not one plain
 * command, or a job left with nothing to run here, each stop it (exit 1).
 *
 * Usage: tsx src/cli/ci_local.ts [--job <id>] [--no-pg] [--no-audit] [--record]
 * Exit 0: every job that ran passed and none was blocked (a job skipped by a flag is fine).
 * Exit 1: a command failed, or the workflow could not be derived.
 * Exit 2: usage error (including --record with --job), or --record on a dirty tree.
 * Exit 3: nothing failed but something was BLOCKED (a precondition is missing here).
 *
 * Writes var/ci/<commit>.json and .log (var/ is git-ignored). A run whose tree was dirty
 * before or after, or whose commit changed, is written as <commit>-dirty.json and .log, so
 * a record named after a bare commit was clean before and after. With --record on a tree
 * clean before and after, appends one line to docs/status/gate_runs.jsonl.
 *
 * Environment values are never printed or stored: only variable NAMES are. Child output and
 * every string written to a file pass through a redactor (makeRedactor) first.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	accessSync,
	appendFileSync,
	constants,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const BLOCKED_EXIT = 3;
export const USAGE_EXIT = 2;
export const WORKFLOW_PATH = ".github/workflows/ci.yml";
export const GATE_RUNS_PATH = "docs/status/gate_runs.jsonl";
/** The jobs that --no-pg and --no-audit skip; a test checks both exist in the workflow. */
export const NO_PG_JOB = "postgres";
export const NO_AUDIT_JOB = "audit";

export type Verdict = "passed" | "failed" | "blocked" | "skipped";
export const RUN_VERDICTS = [
	"passed",
	"failed",
	"blocked",
	"incomplete",
] as const;
export type RunVerdict = (typeof RUN_VERDICTS)[number];
export type Env = Readonly<Record<string, string | undefined>>;
type Obj = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Derivation: workflow text -> planned jobs.
// ---------------------------------------------------------------------------

/**
 * The keys the real workflow uses, and no others. Anything else (if, continue-on-error,
 * working-directory, strategy, env outside a run step, ...) could make the hosted run
 * differ from this one, so the derivation refuses it. Change these on purpose.
 */
const TOP_LEVEL_KEYS = [
	"name",
	"on",
	"permissions",
	"concurrency",
	"defaults",
	"jobs",
];
const JOB_KEYS = ["name", "runs-on", "timeout-minutes", "services", "steps"];
const USES_STEP_KEYS = ["name", "uses", "with"];
const RUN_STEP_KEYS = ["name", "run", "env"];
/** The only `defaults` allowed: bash, as the hosted runner uses. */
const DEFAULTS = JSON.stringify({ run: { shell: "bash" } });

/** `uses:` actions that only prepare a hosted runner; anything else stops the derivation. */
export const HOSTED_ACTIONS: Readonly<Record<string, string>> = {
	"actions/checkout":
		"checks the commit out on a fresh hosted runner; here the working tree is used as it is, and its commit and changed paths are recorded",
	"actions/setup-node":
		"installs Node on the hosted runner; here the installed node is used and its version is recorded",
	"pnpm/action-setup":
		"installs pnpm on the hosted runner; here the installed pnpm is used and its version is recorded",
};

export interface SetupRule {
	readonly id: string;
	readonly reason: string;
	/** Does the step look like this kind of setup? Decided by content, never by position. */
	readonly claims: (lines: readonly string[]) => boolean;
	/** A claimed step is skipped only if EVERY logical line matches one of these; else refused. */
	readonly forms: readonly RegExp[];
}

/** Characters allowed inside a quoted path or value of an install-only form: no $( and no backtick. */
const P = String.raw`[A-Za-z0-9_.\/\${}-]*`;
const GITHUB_PATH_WRITE = new RegExp(
	String.raw`^echo "\$RUNNER_TEMP\/${P}" >> "\$GITHUB_PATH"$`,
);

/** `run:` steps that only prepare a hosted runner. Each is used by the real workflow (tested). */
export const SETUP_RULES: readonly SetupRule[] = [
	{
		id: "dependency-install",
		reason:
			"installs dependencies on a fresh hosted runner; here the existing node_modules (and mobile/node_modules, made once by `npm ci --prefix mobile --ignore-scripts`) is used (the stand-in never reinstalls while others work in the tree)",
		claims: (lines) =>
			lines.some(
				(line) =>
					/^pnpm\s+(i|install|add|ci)(\s|$)/.test(line) ||
					/^npm\s+(i|install|add|ci)\s+--prefix\s+mobile(\s|$)/.test(line),
			),
		forms: [
			/^pnpm install --frozen-lockfile$/,
			/^npm ci --prefix mobile --ignore-scripts$/,
		],
	},
	{
		id: "hosted-tool-install",
		reason:
			"downloads and verifies a tool (gitleaks) onto the hosted runner's PATH; here the tool must already be installed, which is checked as a precondition",
		claims: (lines) => lines.some((line) => line.includes("$GITHUB_PATH")),
		forms: [
			new RegExp(
				String.raw`^[A-Za-z_][A-Za-z0-9_]*=("${P}"|[A-Za-z0-9_.\/-]*)$`,
			),
			new RegExp(
				String.raw`^curl --proto '=https' --tlsv1\.2 -fsSL -o "\$RUNNER_TEMP\/${P}" "https:\/\/github\.com\/${P}"$`,
			),
			new RegExp(
				String.raw`^echo "[0-9a-f]{64}  \$RUNNER_TEMP\/${P}" \| sha256sum --check --strict -$`,
			),
			new RegExp(String.raw`^mkdir -p "\$RUNNER_TEMP\/${P}"$`),
			new RegExp(
				String.raw`^tar -xzf "\$RUNNER_TEMP\/${P}" -C "\$RUNNER_TEMP\/${P}"$`,
			),
			GITHUB_PATH_WRITE,
		],
	},
];

export interface PlannedCommand {
	readonly line: string;
	readonly argv: readonly string[];
	/** Index of the step in the job's steps. */
	readonly step: number;
	/** Names of the step's `env:` in the workflow; their values are hosted-runner values and are not applied. */
	readonly workflowEnvNames: readonly string[];
}

export interface SkippedStep {
	readonly step: number;
	/** `uses <action>` or `rule <id>`. */
	readonly rule: string;
	readonly reason: string;
}

export interface PlannedJob {
	readonly id: string;
	readonly stepCount: number;
	readonly timeoutMinutes: number | undefined;
	readonly commands: readonly PlannedCommand[];
	readonly skipped: readonly SkippedStep[];
	/** Service containers the hosted job starts; the stand-in starts none. */
	readonly services: readonly string[];
}

export type StepClass =
	| { readonly kind: "run"; readonly lines: readonly string[] }
	| { readonly kind: "skip"; readonly rule: string; readonly reason: string };

const PLAIN_TOKEN = /^[A-Za-z0-9_:./=@+,%-]+$/;
const PLAIN_PROGRAM = /^[A-Za-z0-9_./-]+$/;

function isObj(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(node: Obj, allowed: readonly string[], where: string): void {
	for (const key of Object.keys(node)) {
		if (!allowed.includes(key)) {
			throw new Error(
				`${where}: key "${key}" is not allowed (the stand-in accepts only ${allowed.join(", ")}); a key it does not understand could make the hosted run differ from this one`,
			);
		}
	}
}

/** A script's lines with backslash continuations joined, trimmed; blanks and comments dropped. */
function logicalLines(script: string): string[] {
	return script
		.replace(/\s*\\\n\s*/g, " ")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !line.startsWith("#"));
}

export function classifyStep(step: unknown): StepClass {
	if (!isObj(step)) throw new Error("a step is not a mapping");
	const hasRun = typeof step.run === "string";
	const hasUses = typeof step.uses === "string";
	if (hasRun && hasUses) throw new Error("a step has both run and uses");
	if (hasUses) {
		onlyKeys(step, USES_STEP_KEYS, "a uses step");
		const action = String(step.uses).split("@")[0] ?? "";
		const reason = HOSTED_ACTIONS[action];
		if (reason === undefined) {
			throw new Error(
				`step uses ${action}, which the stand-in can neither run nor skip; add it to HOSTED_ACTIONS on purpose or change the workflow`,
			);
		}
		return { kind: "skip", rule: `uses ${action}`, reason };
	}
	if (!hasRun) throw new Error("a step has neither run nor uses");
	onlyKeys(step, RUN_STEP_KEYS, "a run step");
	const lines = logicalLines(String(step.run));
	for (const rule of SETUP_RULES) {
		if (!rule.claims(lines)) continue;
		const stray = lines.find((line) => !rule.forms.some((f) => f.test(line)));
		if (stray !== undefined) {
			throw new Error(
				`step looks like hosted-runner setup (rule ${rule.id}) but this line is not one of its install-only forms, so it would be neither run nor skipped on purpose: ${stray}`,
			);
		}
		return { kind: "skip", rule: `rule ${rule.id}`, reason: rule.reason };
	}
	return { kind: "run", lines };
}

function toArgv(line: string): string[] {
	const argv = line.split(/\s+/);
	const refuse = (): never => {
		throw new Error(
			`run line is not one plain command (no shell syntax and no VAR=value prefix are run here): ${line}`,
		);
	};
	if (!PLAIN_PROGRAM.test(argv[0] ?? "")) refuse();
	for (const token of argv) if (!PLAIN_TOKEN.test(token)) refuse();
	return argv;
}

export function derivePlan(workflowText: string): PlannedJob[] {
	const document: unknown = parse(workflowText);
	if (!isObj(document) || !isObj(document.jobs)) {
		throw new Error("the workflow has no jobs mapping");
	}
	onlyKeys(document, TOP_LEVEL_KEYS, "the workflow");
	if (
		document.defaults !== undefined &&
		JSON.stringify(document.defaults) !== DEFAULTS
	) {
		throw new Error(
			`the workflow's defaults must be exactly ${DEFAULTS} (anything else changes how every run line is executed)`,
		);
	}
	return Object.entries(document.jobs).map(([id, job]) => {
		if (!isObj(job)) throw new Error(`job ${id} is not a mapping`);
		onlyKeys(job, JOB_KEYS, `job ${id}`);
		const steps = job.steps;
		if (!Array.isArray(steps) || steps.length === 0) {
			throw new Error(`job ${id} has no steps`);
		}
		const commands: PlannedCommand[] = [];
		const skipped: SkippedStep[] = [];
		steps.forEach((step: unknown, index) => {
			let kind: StepClass;
			try {
				kind = classifyStep(step);
			} catch (error) {
				throw new Error(`job ${id} step ${index}: ${(error as Error).message}`);
			}
			if (kind.kind === "skip") {
				skipped.push({ step: index, rule: kind.rule, reason: kind.reason });
				return;
			}
			const env = isObj(step) && isObj(step.env) ? Object.keys(step.env) : [];
			for (const line of kind.lines) {
				const where = `job ${id} step ${index}`;
				let argv: string[];
				try {
					argv = toArgv(line);
				} catch (error) {
					throw new Error(`${where}: ${(error as Error).message}`);
				}
				// Only a command the stand-in knows is ever run here (fail closed): a new line in
				// the workflow, such as `npm ci`, must get a profile on purpose first.
				const profile = COMMAND_PROFILES[line];
				if (profile === undefined) {
					throw new Error(
						`${where}: run line "${line}" has no command profile in COMMAND_PROFILES, so the stand-in will not run it; add a profile on purpose or change the workflow`,
					);
				}
				const declared = profile.envNames ?? [];
				const undeclared = env.filter((name) => !declared.includes(name));
				if (undeclared.length > 0) {
					throw new Error(
						`${where}: env ${undeclared.join(", ")} is not allowed: the profile of "${line}" declares no such variable, so the stand-in cannot account for it`,
					);
				}
				commands.push({ line, argv, step: index, workflowEnvNames: env });
			}
		});
		if (commands.length === 0) {
			throw new Error(
				`job ${id} has no command the stand-in can run (only hosted-runner setup); it would prove nothing here`,
			);
		}
		const minutes = job["timeout-minutes"];
		return {
			id,
			stepCount: steps.length,
			timeoutMinutes:
				typeof minutes === "number" && minutes > 0 ? minutes : undefined,
			commands,
			skipped,
			services: isObj(job.services) ? Object.keys(job.services) : [],
		};
	});
}

// ---------------------------------------------------------------------------
// Command profiles and count parsing.
// ---------------------------------------------------------------------------

export type Counts = Record<string, unknown>;

export interface CommandProfile {
	/** An executable that must be on PATH, or the command is BLOCKED without running. */
	readonly requires?: string;
	/** An exit code that, WITH a `BLOCKED:` line in the output, means BLOCKED. */
	readonly blockedExit?: number;
	/** Needs the network: a failure showing a network error code and NO parsed result is BLOCKED. */
	readonly network?: boolean;
	/** Environment variables the command reads; reported by name, set or missing. */
	readonly envNames?: readonly string[];
	readonly counts?: (output: string) => Counts;
}

/** Terminal colour and cursor codes (ESC [ ... letter); built from a string so no control character sits in a regex literal. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");
const stripAnsi = (text: string): string => text.replace(ANSI, "");

function vitestPart(line: string): Record<string, number> | undefined {
	const match = /^(.*?)\s*\((\d+)\)\s*$/.exec(line.trim());
	if (match === null) return undefined;
	const result: Record<string, number> = {};
	for (const part of (match[1] ?? "").split("|")) {
		const found = /^\s*(\d+)\s+([a-z]+)\s*$/.exec(part);
		if (found) result[found[2] as string] = Number(found[1]);
	}
	result.total = Number(match[2]);
	return result;
}

/** The last "Test Files" and "Tests" summary lines of a vitest run. */
/** "1 failed, 4 passed, 5 total" as { failed: 1, passed: 4, total: 5 }. */
function jestPart(text: string): Record<string, number> | undefined {
	const result: Record<string, number> = {};
	for (const part of text.split(",")) {
		const found = /^\s*(\d+)\s+([a-z]+)\s*$/.exec(part);
		if (found === null) return undefined;
		result[found[2] as string] = Number(found[1]);
	}
	return result;
}

/** Jest's summary (the phone app, mobile/): `Test Suites:` and `Tests:` lines. */
export function parseJestCounts(output: string): Counts {
	const counts: Counts = {};
	for (const line of stripAnsi(output).split("\n")) {
		const suites = /^\s*Test Suites:\s+(.*)$/.exec(line);
		const tests = /^\s*Tests:\s+(.*)$/.exec(line);
		const part = jestPart((suites ?? tests)?.[1] ?? "");
		if (part === undefined) continue;
		if (suites) counts.testFiles = part;
		else if (tests) counts.tests = part;
	}
	return counts;
}

export function parseVitestCounts(output: string): Counts {
	const counts: Counts = {};
	for (const line of stripAnsi(output).split("\n")) {
		const files = /^\s*Test Files\s+(.*)$/.exec(line);
		const tests = /^\s*Tests\s+(.*)$/.exec(line);
		if (files) {
			const part = vitestPart(files[1] ?? "");
			if (part) counts.testFiles = part;
		} else if (tests) {
			const part = vitestPart(tests[1] ?? "");
			if (part) counts.tests = part;
		}
	}
	return counts;
}

export function parseSimCounts(output: string): Counts {
	const match = /^fixtures: (\d+) passed, (\d+) failed\s*$/m.exec(
		stripAnsi(output),
	);
	return match
		? { fixtures: { passed: Number(match[1]), failed: Number(match[2]) } }
		: {};
}

export function parseGitleaksCounts(output: string): Counts {
	const text = stripAnsi(output);
	const counts: Counts = {};
	const scanned = /(\d+) commits scanned/.exec(text);
	if (scanned) counts.commitsScanned = Number(scanned[1]);
	const leaks = /leaks found: (\d+)/.exec(text);
	if (leaks) counts.leaks = Number(leaks[1]);
	else if (/no leaks found/.test(text)) counts.leaks = 0;
	return counts;
}

export function parseAuditCounts(output: string): Counts {
	const text = stripAnsi(output);
	if (/No known vulnerabilities found/.test(text))
		return { vulnerabilities: 0 };
	const found = /(\d+) vulnerabilit(?:y|ies) found/.exec(text);
	return found ? { vulnerabilities: Number(found[1]) } : {};
}

/** One profile per derived command line; a test fails when the two sets differ. */
export const COMMAND_PROFILES: Readonly<Record<string, CommandProfile>> = {
	"pnpm check": { counts: parseVitestCounts },
	"pnpm sim:all": { counts: parseSimCounts },
	"gitleaks detect --no-banner --redact": {
		requires: "gitleaks",
		counts: parseGitleaksCounts,
	},
	"pnpm audit --prod": { network: true, counts: parseAuditCounts },
	"pnpm audit --audit-level high": { network: true, counts: parseAuditCounts },
	"pnpm test:pg": {
		blockedExit: BLOCKED_EXIT,
		envNames: ["PG_TEST_ADMIN_URL"],
		counts: parseVitestCounts,
	},
	"npm --prefix mobile run typecheck": { requires: "npm" },
	"npm --prefix mobile test": { requires: "npm", counts: parseJestCounts },
	// The app's resolved store config, network off (D-159).
	"npm --prefix mobile run config:check": { requires: "npm" },
};

const NETWORK_ERROR =
	/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT)\b/;

// ---------------------------------------------------------------------------
// Verdicts.
// ---------------------------------------------------------------------------

export function jobVerdict(commands: readonly Verdict[]): Verdict {
	if (commands.includes("failed")) return "failed";
	if (commands.includes("blocked")) return "blocked";
	if (commands.every((verdict) => verdict === "skipped")) return "skipped";
	return "passed";
}

/** 1 if any job failed; 3 if none failed but one was blocked; else 0 (skips are by flag). */
export function exitCodeFor(jobs: readonly Verdict[]): number {
	if (jobs.includes("failed")) return 1;
	if (jobs.includes("blocked")) return BLOCKED_EXIT;
	return 0;
}

/** The whole run: `passed` only when every job ran and passed (complete). */
export function runVerdict(jobs: readonly Verdict[]): RunVerdict {
	if (jobs.includes("failed")) return "failed";
	if (jobs.includes("blocked")) return "blocked";
	return jobs.length > 0 && jobs.every((v) => v === "passed")
		? "passed"
		: "incomplete";
}

// ---------------------------------------------------------------------------
// Redaction: values of sensitive variables never reach a terminal or a file.
// ---------------------------------------------------------------------------

/** Names whose values are credentials even when short. */
const STRONG_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIAL)/i;
/** Names whose values may carry a credential; redacted from 8 characters. */
const SENSITIVE_NAME = /(URL|URI|DSN|AUTH|COOKIE|SESSION)/i;
const STRONG_MIN = 4;
const SENSITIVE_MIN = 8;
/** Below this, nothing is ever redacted, so a tiny value cannot rewrite all output. */
const ABSOLUTE_MIN = 4;
/**
 * A URL username without a password is a credential only when token-like (a token used
 * as the user, `https://<token>@host`); short ones (postgres, git) are names, and
 * redacting them would rewrite every occurrence of the word in test output.
 */
const URL_USER_MIN = 12;
const PACKAGE_FIELD_PREFIX = "npm_package_";

export interface Redactor {
	text(input: string): string;
	/** Holds back at most (longest value - 1) characters, so a value split across writes is still caught. */
	stream(emit: (text: string) => void): {
		write(chunk: string): void;
		end(): void;
	};
}

function decoded(part: string): string {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

export function makeRedactor(env: Env): Redactor {
	const found = new Map<string, string>();
	const add = (value: string, name: string): void => {
		if (value.trim().length < ABSOLUTE_MIN) return;
		if (!found.has(value)) found.set(value, name);
	};
	for (const [name, value] of Object.entries(env)) {
		if (value === undefined || value === "") continue;
		// pnpm exports package.json fields as npm_package_* (committed text, e.g. the
		// `secrets` script). npm_config_* is NOT exempt: it can carry a registry token.
		if (name.startsWith(PACKAGE_FIELD_PREFIX)) continue;
		if (STRONG_NAME.test(name) && value.length >= STRONG_MIN) add(value, name);
		else if (SENSITIVE_NAME.test(name) && value.length >= SENSITIVE_MIN)
			add(value, name);
		// Every value, whatever its name, is checked for a credential inside a URL.
		if (!value.includes("://")) continue;
		let url: URL;
		try {
			url = new URL(value);
		} catch {
			continue;
		}
		// Any userinfo at all makes the WHOLE value secret (a short token as the user).
		if (url.username !== "" || url.password !== "") add(value, name);
		if (url.password !== "") {
			add(url.password, name);
			add(decoded(url.password), name);
		}
		// On its own, a username is redacted only when token-like (see URL_USER_MIN).
		if (url.username.length >= URL_USER_MIN) {
			add(url.username, name);
			add(decoded(url.username), name);
		}
	}
	const pairs = [...found].sort((a, b) => b[0].length - a[0].length);
	const longest = pairs[0]?.[0].length ?? 0;
	const text = (input: string): string => {
		let result = input;
		for (const [value, name] of pairs)
			result = result.split(value).join(`[redacted:${name}]`);
		return result;
	};
	return {
		text,
		stream(emit) {
			let pending = "";
			/** Emits all of `pending` that no value (complete or still arriving) can reach into. */
			const flush = (final: boolean): void => {
				if (pending === "") return;
				let cut = final ? pending.length : pending.length - (longest - 1);
				cut = Math.max(0, Math.min(pending.length, cut));
				// A complete occurrence that straddles the cut is moved wholly before it.
				let moved = true;
				while (moved && cut < pending.length) {
					moved = false;
					for (const [value] of pairs) {
						let at = pending.indexOf(
							value,
							Math.max(0, cut - value.length + 1),
						);
						while (at !== -1 && at < cut) {
							if (at + value.length > cut) {
								cut = at + value.length;
								moved = true;
							}
							at = pending.indexOf(value, at + 1);
						}
					}
				}
				if (cut === 0) return;
				emit(text(pending.slice(0, cut)));
				pending = pending.slice(cut);
			};
			return {
				write(chunk) {
					pending += chunk;
					flush(false);
				},
				end() {
					flush(true);
				},
			};
		},
	};
}

/** Redacts every string (keys included) BEFORE serialising, so JSON escaping cannot hide a value. */
export function serialise(
	redactor: Redactor,
	value: unknown,
	indent?: number,
): string {
	const walk = (node: unknown): unknown => {
		if (typeof node === "string") return redactor.text(node);
		if (Array.isArray(node)) return node.map(walk);
		if (isObj(node))
			return Object.fromEntries(
				Object.entries(node).map(([k, v]) => [redactor.text(k), walk(v)]),
			);
		return node;
	};
	return JSON.stringify(walk(value), null, indent);
}

// ---------------------------------------------------------------------------
// The runner seam.
// ---------------------------------------------------------------------------

export interface ExecOptions {
	readonly onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
	readonly timeoutMs?: number;
}

export interface ExecResult {
	/** null when the child could not start or was ended by a signal. */
	readonly code: number | null;
	/** stdout and stderr, interleaved as received. */
	readonly output: string;
	readonly timedOut: boolean;
	/** The spawn error code (ENOENT ...) when the child could not start. */
	readonly spawnError?: string;
}

export interface CiDeps {
	readonly root: string;
	readonly env: Env;
	readonly workflowText: string;
	readonly packageManager: string;
	readonly nodeVersion: string;
	now(): number;
	exec(argv: readonly string[], options: ExecOptions): Promise<ExecResult>;
	hasExecutable(name: string): boolean;
	mkdir(path: string): void;
	writeFile(path: string, text: string): void;
	appendFile(path: string, text: string): void;
	rename(from: string, to: string): void;
	stdout(text: string): void;
	stderr(text: string): void;
}

const KILL_GRACE_MS = 5_000;
/** After the leader exits, how long its pipes may stay open (held by a grandchild) before we stop reading. */
const DRAIN_MS = 1_000;

/** Process groups of the children running now, so an interrupt can end them too. */
const activeGroups = new Set<number>();

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
	if (pid === undefined) return;
	try {
		process.kill(-pid, signal);
	} catch {
		// the group is already gone
	}
}

/** Ends every running child's process group (used by the parent guards). */
export function endActiveGroups(signal: NodeJS.Signals = "SIGTERM"): void {
	for (const pid of activeGroups) signalGroup(pid, signal);
}

/** How long children get to stop after SIGTERM when this process is told to stop. */
const STOP_WAIT_MS = 2_000;
const STOP_SIGNALS = [
	["SIGINT", 130],
	["SIGTERM", 143],
	["SIGHUP", 129],
] as const;

export interface GuardActions {
	end(signal: NodeJS.Signals): void;
	exit(code: number): void;
	later(ms: number, fn: () => void): void;
}

/**
 * Children run in their own process groups, so nothing reaches them when this process
 * stops unless it passes it on. On SIGINT, SIGTERM or SIGHUP: SIGTERM to the groups, then
 * SIGKILL after STOP_WAIT_MS, then exit (a second signal does both at once). On `exit`
 * (any death: uncaught exception, EPIPE on stdout, process.exit): SIGKILL, since an exit
 * handler cannot wait.
 */
export function installParentGuards(
	target: { on(event: string, listener: () => void): unknown },
	actions: GuardActions,
): void {
	let stopping = false;
	for (const [signal, code] of STOP_SIGNALS) {
		target.on(signal, () => {
			if (stopping) {
				actions.end("SIGKILL");
				actions.exit(code);
				return;
			}
			stopping = true;
			actions.end("SIGTERM");
			actions.later(STOP_WAIT_MS, () => {
				actions.end("SIGKILL");
				actions.exit(code);
			});
		});
	}
	target.on("exit", () => actions.end("SIGKILL"));
}

/** The guards on the real process (used by main). */
export function guardThisProcess(): void {
	installParentGuards(process, {
		end: endActiveGroups,
		exit: (code) => process.exit(code),
		later: (ms, fn) => {
			setTimeout(fn, ms);
		},
	});
}

/**
 * Spawns argv (no shell) in cwd as the leader of its own process group; streams and
 * captures its output. A timeout signals the whole group (grandchildren included). The
 * promise settles when the pipes close, or at most DRAIN_MS after the leader exits; any
 * process left in the group then is sent SIGTERM, as a hosted runner cleans up at job end.
 */
export function realExec(
	argv: readonly string[],
	options: ExecOptions & { readonly cwd: string; readonly env: Env },
): Promise<ExecResult> {
	return new Promise((resolvePromise) => {
		const [command, ...args] = argv;
		let output = "";
		let timedOut = false;
		let settled = false;
		let exitCode: number | null = null;
		let killTimer: NodeJS.Timeout | undefined;
		let drainTimer: NodeJS.Timeout | undefined;
		const child = spawn(command ?? "", args, {
			cwd: options.cwd,
			env: { ...options.env },
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		const pid = child.pid;
		if (pid !== undefined) activeGroups.add(pid);
		const finish = (result: ExecResult): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(drainTimer);
			clearTimeout(killTimer);
			// After a timeout the group already had SIGTERM; whatever is left ignored it.
			if (result.spawnError === undefined)
				signalGroup(pid, timedOut ? "SIGKILL" : "SIGTERM");
			if (pid !== undefined) activeGroups.delete(pid);
			child.stdout?.destroy();
			child.stderr?.destroy();
			resolvePromise(result);
		};
		const timer =
			options.timeoutMs === undefined
				? undefined
				: setTimeout(
						() => {
							timedOut = true;
							signalGroup(pid, "SIGTERM");
							killTimer = setTimeout(
								() => signalGroup(pid, "SIGKILL"),
								KILL_GRACE_MS,
							);
							killTimer.unref();
						},
						Math.max(0, options.timeoutMs),
					);
		for (const stream of ["stdout", "stderr"] as const) {
			child[stream].setEncoding("utf8");
			child[stream].on("data", (chunk: string) => {
				output += chunk;
				options.onOutput?.(stream, chunk);
			});
		}
		child.on("error", (error: NodeJS.ErrnoException) => {
			finish({
				code: null,
				output,
				timedOut,
				spawnError:
					typeof error.code === "string" ? error.code : "spawn failed",
			});
		});
		child.on("exit", (code) => {
			exitCode = code;
			drainTimer = setTimeout(
				() => finish({ code: exitCode, output, timedOut }),
				DRAIN_MS,
			);
		});
		child.on("close", (code) => finish({ code, output, timedOut }));
	});
}

export function hasExecutableOnPath(name: string, env: Env): boolean {
	for (const dir of (env.PATH ?? "").split(":")) {
		if (dir === "") continue;
		const candidate = join(dir, name);
		try {
			accessSync(candidate, constants.X_OK);
			if (statSync(candidate).isFile()) return true;
		} catch {
			// not here
		}
	}
	return false;
}

// ---------------------------------------------------------------------------
// Arguments.
// ---------------------------------------------------------------------------

export type Args =
	| {
			readonly ok: true;
			readonly job: string | undefined;
			readonly noPg: boolean;
			readonly noAudit: boolean;
			readonly record: boolean;
	  }
	| { readonly ok: false; readonly error: string };

export function parseArgs(argv: readonly string[]): Args {
	let job: string | undefined;
	let noPg = false;
	let noAudit = false;
	let record = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--") continue;
		if (arg === "--no-pg") noPg = true;
		else if (arg === "--no-audit") noAudit = true;
		else if (arg === "--record") record = true;
		else if (arg === "--job") {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith("--"))
				return { ok: false, error: "--job needs a job name" };
			job = value;
			i++;
		} else return { ok: false, error: `unknown argument ${arg}` };
	}
	return { ok: true, job, noPg, noAudit, record };
}

// ---------------------------------------------------------------------------
// The command.
// ---------------------------------------------------------------------------

interface CommandRecord {
	command: string;
	verdict: Verdict;
	reason?: string;
	exitCode: number | null;
	startedAt: string | null;
	durationMs: number;
	counts: Counts;
	workflowEnvNames: readonly string[];
}

interface JobRecord {
	id: string;
	verdict: Verdict;
	reason?: string;
	skippedSteps: readonly SkippedStep[];
	servicesNotProvided: readonly string[];
	commands: CommandRecord[];
}

interface Tree {
	commit: string;
	changedPaths: string[];
}

const USAGE =
	"usage: pnpm ci:local [--job <id>] [--no-pg] [--no-audit] [--record]  (--record cannot be used with --job)\n";

async function readTree(deps: CiDeps): Promise<Tree> {
	const head = await deps.exec(["git", "rev-parse", "HEAD"], {});
	const commit = head.output.trim();
	if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(commit)) {
		throw new Error("git rev-parse HEAD did not give a commit");
	}
	// --no-optional-locks: a read-only status must not take the index lock others may need.
	const status = await deps.exec(
		["git", "--no-optional-locks", "status", "--porcelain"],
		{},
	);
	if (status.code !== 0) throw new Error("git status --porcelain failed");
	const changedPaths = status.output
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => line.slice(3));
	return { commit, changedPaths };
}

async function versionOf(
	deps: CiDeps,
	argv: readonly string[],
): Promise<string | null> {
	const result = await deps.exec(argv, {});
	const first = stripAnsi(result.output).trim().split("\n")[0] ?? "";
	return result.code === 0 && first !== "" ? first.slice(0, 64) : null;
}

function seconds(ms: number): string {
	return `${(ms / 1000).toFixed(1)} s`;
}

function skippedCommand(
	command: PlannedCommand,
	reason: string,
): CommandRecord {
	return {
		command: command.line,
		verdict: "skipped",
		reason,
		exitCode: null,
		startedAt: null,
		durationMs: 0,
		counts: {},
		workflowEnvNames: command.workflowEnvNames,
	};
}

export async function ciLocal(
	argv: readonly string[],
	deps: CiDeps,
): Promise<number> {
	const say = (text: string): void => deps.stdout(`ci:local: ${text}\n`);
	const args = parseArgs(argv);
	if (!args.ok) {
		deps.stderr(`ci:local: ${args.error}\n${USAGE}`);
		return USAGE_EXIT;
	}
	if (args.record && args.job !== undefined) {
		deps.stderr(
			`ci:local: --record cannot be used with --job: a recorded line is about the whole workflow\n${USAGE}`,
		);
		return USAGE_EXIT;
	}

	let plan: PlannedJob[];
	try {
		plan = derivePlan(deps.workflowText);
	} catch (error) {
		deps.stderr(
			`ci:local: cannot derive the commands from ${WORKFLOW_PATH}: ${(error as Error).message}\n`,
		);
		return 1;
	}
	const ids = plan.map((job) => job.id);
	if (args.job !== undefined && !ids.includes(args.job)) {
		deps.stderr(
			`ci:local: unknown job ${args.job}; the workflow's jobs are ${ids.join(", ")}\n${USAGE}`,
		);
		return USAGE_EXIT;
	}
	if (
		(args.job === NO_PG_JOB && args.noPg) ||
		(args.job === NO_AUDIT_JOB && args.noAudit)
	) {
		deps.stderr(`ci:local: --job ${args.job} contradicts its skip flag\n`);
		return USAGE_EXIT;
	}

	let tree: Tree;
	try {
		tree = await readTree(deps);
	} catch (error) {
		deps.stderr(`ci:local: ${(error as Error).message}\n`);
		return 1;
	}
	const dirtyBefore = tree.changedPaths.length > 0;
	if (args.record && dirtyBefore) {
		deps.stderr(
			`ci:local: --record refused: the working tree is not clean (${tree.changedPaths.length} changed path(s)); nothing was run\n`,
		);
		return USAGE_EXIT;
	}

	const redactor = makeRedactor(deps.env);
	const startedMs = deps.now();
	const startedAt = new Date(startedMs).toISOString();
	const nameFor = (dirty: boolean): string =>
		dirty ? `${tree.commit}-dirty` : tree.commit;
	// Written under a name of its own and renamed once at the end, so a run that turns
	// dirty never truncates an earlier clean run's <commit>.log.
	const runningLog = `var/ci/${tree.commit}.running-${startedMs}-${process.pid}.log`;
	let logRel = runningLog;
	deps.mkdir(join(deps.root, "var", "ci"));

	const envNames = [
		...new Set(
			plan.flatMap((job) =>
				job.commands.flatMap((command) => [
					...command.workflowEnvNames,
					...(COMMAND_PROFILES[command.line]?.envNames ?? []),
				]),
			),
		),
	].sort();
	const envSet = envNames.filter((name) => (deps.env[name] ?? "") !== "");
	const envMissing = envNames.filter((name) => !envSet.includes(name));

	const versions = {
		node: deps.nodeVersion,
		pnpm: await versionOf(deps, ["pnpm", "--version"]),
		packageManager: deps.packageManager,
		gitleaks: deps.hasExecutable("gitleaks")
			? await versionOf(deps, ["gitleaks", "version"])
			: null,
	};

	say(
		dirtyBefore
			? `commit ${tree.commit}, working tree dirty (${tree.changedPaths.length} changed path(s)): this run proves nothing about the commit itself`
			: `commit ${tree.commit}, working tree clean`,
	);
	say(
		`environment (names only): ${[
			...envSet.map((name) => `${name} set`),
			...envMissing.map((name) => `${name} missing`),
		].join(", ")}`,
	);
	say(`${plan.length} job(s) derived from ${WORKFLOW_PATH}`);
	deps.writeFile(
		join(deps.root, runningLog),
		`# ci:local log, commit ${tree.commit}, dirty ${dirtyBefore}, started ${startedAt}\n`,
	);
	const log = (text: string): void =>
		deps.appendFile(join(deps.root, runningLog), text);

	const jobs: JobRecord[] = [];
	for (const job of plan) {
		let jobSkip: string | undefined;
		if (args.job !== undefined && args.job !== job.id)
			jobSkip = `not selected (--job ${args.job})`;
		else if (args.noPg && job.id === NO_PG_JOB) jobSkip = "skipped by --no-pg";
		else if (args.noAudit && job.id === NO_AUDIT_JOB)
			jobSkip = "skipped by --no-audit";

		const record: JobRecord = {
			id: job.id,
			verdict: "skipped",
			skippedSteps: job.skipped,
			servicesNotProvided: job.services,
			commands: [],
		};
		if (jobSkip !== undefined) {
			record.reason = jobSkip;
			record.commands = job.commands.map((c) => skippedCommand(c, jobSkip));
			jobs.push(record);
			say(`job ${job.id}: skipped (${jobSkip})`);
			continue;
		}
		say(
			`job ${job.id}: ${job.commands.length} command(s); ${job.skipped.length} hosted-runner step(s) skipped (${job.skipped.map((s) => s.rule).join("; ")})`,
		);
		if (job.services.length > 0) {
			say(
				`job ${job.id}: the workflow starts service(s) ${job.services.join(", ")}; the stand-in starts none and uses this computer's environment`,
			);
		}

		const jobStart = deps.now();
		let stopped = false;
		for (const command of job.commands) {
			if (stopped) {
				record.commands.push(
					skippedCommand(
						command,
						"not run: an earlier command in this job did not pass",
					),
				);
				continue;
			}
			const result = await runCommand(
				deps,
				job,
				command,
				jobStart,
				redactor,
				log,
			);
			record.commands.push(result);
			say(
				`job ${job.id}: ${command.line}: ${result.verdict}${result.reason ? ` (${result.reason})` : ""}, ${seconds(result.durationMs)}`,
			);
			if (result.verdict !== "passed") stopped = true;
		}
		// derivePlan guarantees at least one command per job, so this is never vacuous.
		record.verdict = jobVerdict(record.commands.map((c) => c.verdict));
		jobs.push(record);
	}

	// The tree is always read again: a record named as clean was clean before AND after.
	let after: Tree | undefined;
	try {
		after = await readTree(deps);
	} catch {
		after = undefined;
	}
	const changedDuringRun =
		after === undefined ||
		after.commit !== tree.commit ||
		after.changedPaths.join("\n") !== tree.changedPaths.join("\n");
	const dirty = dirtyBefore || changedDuringRun;
	if (changedDuringRun)
		say("the working tree or commit changed during the run");
	logRel = `var/ci/${nameFor(dirty)}.log`;
	deps.rename(join(deps.root, runningLog), join(deps.root, logRel));
	const recordRel = `var/ci/${nameFor(dirty)}.json`;

	const verdicts = jobs.map((job) => job.verdict);
	let exitCode = exitCodeFor(verdicts);
	const verdict = runVerdict(verdicts);
	const complete = verdict === "passed";
	const finishedMs = deps.now();

	if (args.record) {
		if (changedDuringRun) {
			say(
				`not recorded in ${GATE_RUNS_PATH}: the working tree or commit changed during the run`,
			);
			if (exitCode === 0) exitCode = BLOCKED_EXIT;
		} else {
			const line = {
				date: startedAt,
				commit: tree.commit,
				source: "ci:local",
				args: [...argv],
				complete,
				verdict,
				exitCode,
				jobs: Object.fromEntries(
					jobs.map((job) => {
						const counts = Object.fromEntries(
							job.commands
								.filter((c) => Object.keys(c.counts).length > 0)
								.map((c) => [c.command, c.counts]),
						);
						return [
							job.id,
							{
								verdict: job.verdict,
								...(job.reason === undefined ? {} : { reason: job.reason }),
								...(Object.keys(counts).length > 0 ? { counts } : {}),
							},
						];
					}),
				),
			};
			deps.mkdir(join(deps.root, dirname(GATE_RUNS_PATH)));
			deps.appendFile(
				join(deps.root, GATE_RUNS_PATH),
				`${serialise(redactor, line)}\n`,
			);
			say(`recorded one line in ${GATE_RUNS_PATH}`);
		}
	}

	const full = {
		schema: 1,
		tool: "ci:local",
		note: "a local run of the workflow's commands on one computer; it proves only what these commands observed here; it is not a hosted CI run",
		commit: tree.commit,
		dirty,
		changedDuringRun,
		changedPaths: tree.changedPaths,
		startedAt,
		finishedAt: new Date(finishedMs).toISOString(),
		durationMs: finishedMs - startedMs,
		args: [...argv],
		versions,
		env: { set: envSet, missing: envMissing },
		workflow: {
			path: WORKFLOW_PATH,
			sha256: createHash("sha256").update(deps.workflowText).digest("hex"),
		},
		log: logRel,
		complete,
		verdict,
		jobs,
		exitCode,
	};
	deps.writeFile(
		join(deps.root, recordRel),
		`${serialise(redactor, full, 2)}\n`,
	);
	say("summary:");
	for (const job of jobs) {
		const counts = job.commands
			.filter((c) => Object.keys(c.counts).length > 0)
			.map((c) => `${c.command} ${JSON.stringify(c.counts)}`)
			.join("; ");
		say(
			`  ${job.id.padEnd(10)} ${job.verdict.toUpperCase()}${job.reason ? ` (${job.reason})` : ""}${counts ? `  ${counts}` : ""}`,
		);
	}
	say(`run ${verdict}${complete ? "" : " (not every job ran and passed)"}`);
	say(`exit ${exitCode}; record ${recordRel}; log ${logRel}`);
	return exitCode;
}

async function runCommand(
	deps: CiDeps,
	job: PlannedJob,
	command: PlannedCommand,
	jobStart: number,
	redactor: Redactor,
	log: (text: string) => void,
): Promise<CommandRecord> {
	const profile = COMMAND_PROFILES[command.line] ?? {};
	const started = deps.now();
	const base = {
		command: command.line,
		startedAt: new Date(started).toISOString(),
		workflowEnvNames: command.workflowEnvNames,
	};
	if (profile.requires !== undefined && !deps.hasExecutable(profile.requires)) {
		const reason = `${profile.requires} is not installed (not found on PATH)`;
		log(`\n=== ${job.id}: ${command.line}: BLOCKED: ${reason}\n`);
		return {
			...base,
			verdict: "blocked",
			reason,
			exitCode: null,
			durationMs: 0,
			counts: {},
		};
	}

	log(`\n=== ${job.id}: ${command.line}\n`);
	deps.stdout(`\n--- ${job.id}: ${command.line}\n`);
	const out = redactor.stream((text) => deps.stdout(text));
	const err = redactor.stream((text) => deps.stderr(text));
	const timeoutMs =
		job.timeoutMinutes === undefined
			? undefined
			: job.timeoutMinutes * 60_000 - (started - jobStart);
	const result = await deps.exec(command.argv, {
		onOutput: (stream, chunk) =>
			stream === "stdout" ? out.write(chunk) : err.write(chunk),
		...(timeoutMs === undefined ? {} : { timeoutMs }),
	});
	out.end();
	err.end();
	const durationMs = deps.now() - started;
	log(redactor.text(stripAnsi(result.output)));
	const counts = profile.counts?.(result.output) ?? {};
	const blockedLine = stripAnsi(result.output)
		.split("\n")
		.find((l) => l.includes("BLOCKED:"));

	let verdict: Verdict;
	let reason: string | undefined;
	if (result.timedOut) {
		verdict = "failed";
		reason = `timed out: the job's timeout-minutes (${job.timeoutMinutes}) ran out`;
	} else if (result.spawnError === "ENOENT") {
		verdict = "blocked";
		reason = `could not start ${command.argv[0]}: ENOENT (not installed)`;
	} else if (result.spawnError !== undefined) {
		verdict = "failed";
		reason = `could not start ${command.argv[0]}: ${result.spawnError}`;
	} else if (result.code === 0) {
		verdict = "passed";
	} else if (
		profile.blockedExit !== undefined &&
		result.code === profile.blockedExit &&
		blockedLine !== undefined
	) {
		verdict = "blocked";
		reason = redactor
			.text(
				blockedLine
					.slice(blockedLine.indexOf("BLOCKED:") + "BLOCKED:".length)
					.trim(),
			)
			.slice(0, 200);
	} else if (
		profile.network &&
		Object.keys(counts).length === 0 &&
		NETWORK_ERROR.test(result.output)
	) {
		verdict = "blocked";
		reason = `no network: the registry could not be reached (${NETWORK_ERROR.exec(result.output)?.[1]})`;
	} else {
		verdict = "failed";
		reason =
			result.code === null
				? "ended by a signal"
				: profile.blockedExit === result.code
					? `exit ${result.code} without a BLOCKED: line`
					: `exit ${result.code}`;
	}
	log(
		`\n=== ${job.id}: ${command.line}: ${verdict} (exit ${result.code}, ${seconds(durationMs)})\n`,
	);
	return {
		...base,
		verdict,
		...(reason === undefined ? {} : { reason }),
		exitCode: result.code,
		durationMs,
		counts,
	};
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

/** True when argv[1] is this module, compared as real paths (so #, ? and symlinks are fine). */
export function isEntryPoint(
	argv1: string | undefined,
	moduleUrl: string,
): boolean {
	if (argv1 === undefined) return false;
	try {
		return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
	} catch {
		return false;
	}
}

async function main(): Promise<void> {
	const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
	const workflowText = readFileSync(join(root, WORKFLOW_PATH), "utf8");
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
		packageManager?: unknown;
	};
	const env = process.env;
	// Children run in their own process groups: pass a stop (or this process's death) on.
	guardThisProcess();
	const code = await ciLocal(process.argv.slice(2), {
		root,
		env,
		workflowText,
		packageManager: String(pkg.packageManager ?? ""),
		nodeVersion: process.version,
		now: () => Date.now(),
		exec: (argv, options) => realExec(argv, { ...options, cwd: root, env }),
		hasExecutable: (name) => hasExecutableOnPath(name, env),
		mkdir: (path) => mkdirSync(path, { recursive: true }),
		writeFile: (path, text) => writeFileSync(path, text),
		appendFile: (path, text) => appendFileSync(path, text),
		rename: (from, to) => renameSync(from, to),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	process.exitCode = code;
	process.stdout.write("", () =>
		process.stderr.write("", () => process.exit(code)),
	);
}

if (isEntryPoint(process.argv[1], import.meta.url)) await main();
