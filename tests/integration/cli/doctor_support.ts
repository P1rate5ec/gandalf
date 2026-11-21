import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { SystemClock } from "../../../src/adapters/clock/system.js";
import { pidNamespace } from "../../../src/adapters/spool/lock_file.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import type { DoctorContext } from "../../../src/cli/doctor.js";
import type { Database } from "../../../src/db/client.js";
import {
	SYSTEM_TIMERS,
	type Timers,
} from "../../../src/services/doctor/bounded.js";
import {
	type DoctorReport,
	doctorReportSchema,
} from "../../../src/services/doctor/report.js";
import { capture } from "./support.js";

/** Looks like a secret; no output of the command may ever contain it. */
export const SENTINEL = "ZZsentinel9f3c1e77aaQQ";
export const GATED_COMMIT = "c".repeat(40);

/** A stand-in repository: only the gate record the command reads from it. */
export function makeRepo(lastLine?: Record<string, unknown>): string {
	const root = mkdtempSync(join(tmpdir(), "nick-doctor-repo-"));
	mkdirSync(join(root, "docs/status"), { recursive: true });
	writeFileSync(
		join(root, "docs/status/gate_runs.jsonl"),
		`${JSON.stringify(
			lastLine ?? {
				date: "2026-11-19T13:12:52.597Z",
				commit: GATED_COMMIT,
				complete: true,
				verdict: "passed",
			},
		)}\n`,
	);
	return root;
}

/** An environment the brain would accept, pointing at PostgreSQL, every secret a sentinel. */
export function completeEnv(spoolDir: string): Record<string, string> {
	return {
		BRAIN_API_TOKEN: `${SENTINEL}-token-long-enough`,
		LLM_PROVIDER: "anthropic",
		ANTHROPIC_API_KEY: `${SENTINEL}-key`,
		LLM_MODEL: "claude-haiku-5-5",
		DATABASE_URL: `postgres://runtime:${SENTINEL}@db-${SENTINEL}.example:5432/nick`,
		DATABASE_MIGRATE: "off",
		SPOOL_DIR: spoolDir,
	};
}

export interface Run {
	code: number;
	stdout: string;
	stderr: string;
	/** Everything the command printed, on either stream. */
	all: string;
}

export interface Harness {
	ctx: DoctorContext;
	run(argv?: string[]): Promise<Run>;
	json(argv?: string[]): Promise<{ run: Run; report: DoctorReport }>;
}

/**
 * A context around a test database, a temporary spool directory and a stand-in repository.
 * `driver` is what the command is told the database is: "postgres" exercises the role check's
 * logic on PGlite (whose one session is the owner); the embedded case passes `db: undefined`.
 */
export function harness(options: {
	db: Database | undefined;
	driver?: "postgres" | "pglite";
	spoolDir: string;
	repoRoot: string;
	env?: Record<string, string | undefined>;
	over?: Partial<DoctorContext>;
}): Harness {
	const { runDoctor, DEFAULT_CHECK_TIMEOUT_MS } = doctorModule;
	const base: Omit<DoctorContext, "stdout" | "stderr"> = {
		env: options.env ?? completeEnv(options.spoolDir),
		clock: new SystemClock(),
		timers: SYSTEM_TIMERS,
		timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
		repoRoot: options.repoRoot,
		cwd: options.repoRoot,
		businessConfigPath: join(options.repoRoot, "business.yaml"),
		openDatabase: async () =>
			options.db === undefined
				? undefined
				: {
						driver: options.driver ?? "postgres",
						db: options.db,
						close: async () => undefined,
					},
		gitHead: async () => `${GATED_COMMIT}\n`,
		...options.over,
	};
	const run = async (argv: string[] = []): Promise<Run> => {
		const io = capture();
		const code = await runDoctor(argv, { ...base, ...io.io });
		const stdout = io.out.join("");
		const stderr = io.err.join("");
		return { code, stdout, stderr, all: stdout + stderr };
	};
	return {
		ctx: { ...base, stdout: () => undefined, stderr: () => undefined },
		run,
		async json(argv = []) {
			const done = await run([...argv, "--json"]);
			return {
				run: done,
				report: doctorReportSchema.parse(JSON.parse(done.stdout)),
			};
		},
	};
}

let doctorModule: typeof import("../../../src/cli/doctor.js");
/** Loads the command once (a static import here would hide a missing module behind this file). */
export async function loadDoctor(): Promise<void> {
	doctorModule = await import("../../../src/cli/doctor.js");
}

export const statusOf = (report: DoctorReport, id: string) =>
	report.checks.find((check) => check.id === id)?.status;
export const codeOf = (report: DoctorReport, id: string) =>
	report.checks.find((check) => check.id === id)?.code;

/** A business file with every fact the command asks about. */
export function writeBusiness(root: string, text = "{}\n"): void {
	writeFileSync(join(root, "business.yaml"), text);
}
export const FULL_BUSINESS = `
business: { name: "${SENTINEL} Construction" }
locale: { timezone: America/Toronto }
topics:
  services: { answer: "${SENTINEL} decks" }
  service_area: { answer: "${SENTINEL} city" }
  hours: { answer: "${SENTINEL} nine to five" }
  emergency_policy: { answer: "${SENTINEL} call" }
handoff: { transfer_target_e164: "+15555550123" }
emergency: { script_text: "${SENTINEL} script" }
scheduling:
  enabled: true
  weekly: [{ day: 1, open: "09:00", close: "17:00" }]
`;

/** A spool record full of a caller's details, each carrying the sentinel. */
export function spoolRecord(): SpoolRecord {
	return {
		spool_id: randomUUID(),
		recorded_at: "2026-11-20T10:00:00.000Z",
		call: {
			provider: "test",
			provider_call_id: `call-${randomUUID()}`,
			from_e164: "+15555550188",
			to_e164: "+15555550199",
		},
		captured: { name: `${SENTINEL} Person`, phone: "+15555550188" },
		turns: [{ role: "caller", text: `${SENTINEL} my roof leaks` }],
		reason: "database_unavailable",
	};
}

/** A lock file as a brain writes it, naming `pid` on this host and pid namespace. */
export function writeLock(spoolDir: string, pid: number): void {
	mkdirSync(spoolDir, { recursive: true });
	const namespace = pidNamespace();
	writeFileSync(
		join(spoolDir, "brain.lock"),
		JSON.stringify({
			pid,
			host: hostname(),
			token: randomUUID(),
			...(namespace === undefined ? {} : { pid_namespace: namespace }),
		}),
	);
}

/** The pid of a process that has already exited. */
export function exitedPid(): number {
	const done = spawnSync(process.execPath, ["-e", ""]);
	if (done.pid === undefined || done.pid === 0 || done.status !== 0)
		throw new Error("could not run a child to get an exited pid");
	return done.pid;
}

/** Every entry under `dir`: type, mode, size, modification time and content digest. */
export function listing(dir: string): string[] {
	const out: string[] = [];
	const walk = (path: string, name: string) => {
		const info = lstatSync(path);
		const digest = info.isFile()
			? createHash("sha256").update(readFileSync(path)).digest("hex")
			: "-";
		out.push(
			`${name} ${info.isDirectory() ? "d" : "f"} ${info.mode} ${info.size} ${info.mtimeMs} ${digest}`,
		);
		if (info.isDirectory())
			for (const child of readdirSync(path).sort())
				walk(join(path, child), `${name}/${child}`);
	};
	walk(dir, ".");
	return out;
}

/** The row count of every table in schema public. */
export async function rowCounts(db: Database): Promise<Record<string, number>> {
	const tables = await db.execute(
		sql`select tablename from pg_catalog.pg_tables where schemaname = 'public' order by 1`,
	);
	const out: Record<string, number> = {};
	for (const row of tables.rows) {
		const name = String(row.tablename);
		const count = await db.execute(
			sql`select count(*)::int as n from ${sql.identifier(name)}`,
		);
		out[name] = Number(count.rows[0]?.n);
	}
	return out;
}

/** Timers that fire only when `fire` is called, so no case depends on this machine's speed. */
export function manualTimers(): { timers: Timers; fire(): void } {
	const pending = new Set<() => void>();
	return {
		timers: {
			set(fn) {
				pending.add(fn);
				return () => {
					pending.delete(fn);
				};
			},
		},
		fire() {
			for (const fn of [...pending]) {
				pending.delete(fn);
				fn();
			}
		},
	};
}
