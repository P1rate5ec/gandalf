/**
 * Where the test drive finds the tools of its throwaway local PostgreSQL (initdb, pg_ctl, psql,
 * createdb, dropdb, pg_isready), on macOS, Linux and Windows. Before 2026-12-16 the folder was the
 * Homebrew one, written in; that stays the first place looked on a Mac with a cluster made by it.
 *
 * Order: `GANDALF_PG_BIN` when set (used as given, or refused by name: never a silent fallback),
 * then `pg_config --bindir`, then the first folder on PATH that holds `pg_ctl`, then the Homebrew
 * folders, then the distribution folders (`/usr/lib/postgresql/<n>/bin`, highest first), then on
 * Windows `C:\Program Files\PostgreSQL\<n>\bin`. When the test cluster already exists, the first
 * folder whose major version matches its `PG_VERSION` wins, because a cluster starts only with
 * its own major version. Otherwise the first folder of version 15 or later.
 *
 * The data folder (`var/pg17`), the port (54329), the loopback-only listening and the trust login
 * are not chosen here and do not change.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { isDirectRun } from "./open_database.js";

/** The oldest major version the repository's PostgreSQL proofs accept (README, `test:pg`). */
export const MIN_PG_MAJOR = 15;

type Env = Record<string, string | undefined>;

/** What the search may look at. Injected so the order can be tested without PostgreSQL. */
export interface PgProbe {
	readonly env: Env;
	readonly platform: NodeJS.Platform;
	/** True when the file exists. */
	readonly exists: (path: string) => boolean;
	/** The names in a folder; empty when it cannot be read. */
	readonly list: (folder: string) => readonly string[];
	/** The command's standard output, or undefined when it could not run or failed. */
	readonly run: (
		command: string,
		args: readonly string[],
	) => string | undefined;
	/** The major version of the existing test cluster, or undefined when there is none. */
	readonly clusterMajor: number | undefined;
}

export type PgBinSource =
	| "GANDALF_PG_BIN"
	| "pg_config"
	| "PATH"
	| "Homebrew"
	| "system";

export interface PgBinFound {
	readonly bin: string;
	readonly source: PgBinSource;
	readonly major: number;
}

export type PgBinResult =
	| { readonly ok: true; readonly found: PgBinFound }
	| { readonly ok: false; readonly problem: string };

const exe = (platform: NodeJS.Platform, tool: string): string =>
	platform === "win32" ? `${tool}.exe` : tool;

/** The path of one tool in a bin folder, with `.exe` on Windows. */
export function pgTool(
	bin: string,
	tool: string,
	platform: NodeJS.Platform = process.platform,
): string {
	return join(bin, exe(platform, tool));
}

/** "pg_ctl (PostgreSQL) 16.11 (Ubuntu ...)" gives 16; anything else gives undefined. */
export function parseMajor(
	versionLine: string | undefined,
): number | undefined {
	const match = /\(PostgreSQL\)\s+(\d+)/.exec(versionLine ?? "");
	return match ? Number(match[1]) : undefined;
}

/** Numbered sub-folders, highest first ("17", "16"...); other names are ignored. */
function numbered(names: readonly string[]): string[] {
	return names
		.filter((name) => /^\d+(\.\d+)?$/.test(name))
		.sort((a, b) => Number.parseFloat(b) - Number.parseFloat(a));
}

/** Every folder worth trying, in the documented order, with where each came from. */
export function pgBinCandidates(
	probe: PgProbe,
): { bin: string; source: PgBinSource }[] {
	const { env, platform } = probe;
	const out: { bin: string; source: PgBinSource }[] = [];
	const add = (bin: string | undefined, source: PgBinSource): void => {
		if (bin && !out.some((seen) => seen.bin === bin)) out.push({ bin, source });
	};
	const bindir = probe.run(exe(platform, "pg_config"), ["--bindir"])?.trim();
	add(bindir, "pg_config");
	const path = env.PATH ?? env.Path ?? "";
	const sep = platform === "win32" ? ";" : delimiter;
	for (const folder of path.split(sep).filter(Boolean))
		if (probe.exists(pgTool(folder, "pg_ctl", platform))) {
			add(folder, "PATH");
			break;
		}
	if (platform === "darwin")
		for (const prefix of ["/opt/homebrew/opt", "/usr/local/opt"])
			for (const major of ["17", "16", "15", "18"])
				add(`${prefix}/postgresql@${major}/bin`, "Homebrew");
	if (platform === "linux") {
		for (const major of numbered(probe.list("/usr/lib/postgresql")))
			add(`/usr/lib/postgresql/${major}/bin`, "system");
		for (const name of probe
			.list("/usr")
			.filter((n) => /^pgsql-\d+$/.test(n))
			.sort((a, b) => Number(b.slice(6)) - Number(a.slice(6))))
			add(`/usr/${name}/bin`, "system");
	}
	if (platform === "win32") {
		const roots = [
			env.ProgramFiles ?? "C:\\Program Files",
			env.ProgramW6432,
		].filter((r): r is string => Boolean(r));
		for (const root of roots) {
			const base = `${root}\\PostgreSQL`;
			for (const major of numbered(probe.list(base)))
				add(`${base}\\${major}\\bin`, "system");
		}
	}
	return out;
}

/** The folder the test drive uses, or why there is none. Pure apart from the probe. */
export function findPgBin(probe: PgProbe): PgBinResult {
	const { env, platform } = probe;
	const version = (bin: string): number | undefined =>
		probe.exists(pgTool(bin, "pg_ctl", platform))
			? parseMajor(probe.run(pgTool(bin, "pg_ctl", platform), ["--version"]))
			: undefined;
	const chosen = env.GANDALF_PG_BIN?.trim();
	if (chosen) {
		const major = version(chosen);
		if (major === undefined)
			return {
				ok: false,
				problem: `GANDALF_PG_BIN is set, but ${pgTool(chosen, "pg_ctl", platform)} is not there or does not run. Point it at the folder that holds pg_ctl, or unset it.`,
			};
		if (probe.clusterMajor !== undefined && probe.clusterMajor !== major)
			return {
				ok: false,
				problem: `GANDALF_PG_BIN holds PostgreSQL ${major}, but the test cluster var/pg17 was made with ${probe.clusterMajor}. Point it at PostgreSQL ${probe.clusterMajor}, or move var/pg17 away and run the setup again.`,
			};
		return {
			ok: true,
			found: { bin: chosen, source: "GANDALF_PG_BIN", major },
		};
	}
	const usable: PgBinFound[] = [];
	for (const { bin, source } of pgBinCandidates(probe)) {
		const major = version(bin);
		if (major !== undefined) usable.push({ bin, source, major });
	}
	const wanted = probe.clusterMajor;
	const pick =
		wanted !== undefined
			? usable.find((one) => one.major === wanted)
			: usable.find((one) => one.major >= MIN_PG_MAJOR);
	if (pick) return { ok: true, found: pick };
	if (wanted !== undefined)
		return {
			ok: false,
			problem: `the test cluster var/pg17 was made with PostgreSQL ${wanted}, and no PostgreSQL ${wanted} tools were found${usable.length ? ` (found: ${usable.map((u) => u.major).join(", ")})` : ""}. Install them, or set GANDALF_PG_BIN to their bin folder.`,
		};
	return {
		ok: false,
		problem: `no PostgreSQL ${MIN_PG_MAJOR} or later was found (looked at pg_config, PATH${platform === "darwin" ? ", Homebrew" : platform === "linux" ? ", /usr/lib/postgresql" : platform === "win32" ? ", Program Files\\PostgreSQL" : ""}). Run scripts/setup/setup.sh (or setup.ps1 on Windows), or set GANDALF_PG_BIN to the folder that holds pg_ctl.`,
	};
}

/** The real probe: this machine, this environment, the cluster under `dataDir`. */
export function systemProbe(
	dataDir: string,
	env: Env = process.env,
	platform: NodeJS.Platform = process.platform,
): PgProbe {
	let clusterMajor: number | undefined;
	try {
		const text = readFileSync(join(dataDir, "PG_VERSION"), "utf8").trim();
		clusterMajor = /^\d+$/.test(text) ? Number(text) : undefined;
	} catch {
		clusterMajor = undefined;
	}
	return {
		env,
		platform,
		exists: (path) => existsSync(path),
		list: (folder) => {
			try {
				return readdirSync(folder);
			} catch {
				return [];
			}
		},
		run: (command, args) => {
			const seen = spawnSync(command, [...args], {
				encoding: "utf8",
				timeout: 10_000,
				stdio: ["ignore", "pipe", "ignore"],
			});
			return seen.status === 0 ? seen.stdout : undefined;
		},
		clusterMajor,
	};
}

/**
 * The login name of the local superuser: the operating-system user that ran `initdb`, as initdb
 * itself names it. `GANDALF_PG_USER` overrides it. An empty USER (some containers) is skipped.
 */
export function pgUser(
	env: Env = process.env,
	osUser: () => string = () => userInfo().username,
): string {
	for (const name of [env.GANDALF_PG_USER, env.USER, env.USERNAME])
		if (name?.trim()) return name.trim();
	try {
		return osUser() || "postgres";
	} catch {
		return "postgres";
	}
}

/**
 * `tsx src/cli/testdrive_postgres.ts [data-folder]`, for scripts/setup/: prints one line,
 * `<bin folder>\t<major>\t<source>`, exit 0; or the reason on stderr, exit 1.
 */
if (isDirectRun(import.meta.url)) {
	const result = findPgBin(systemProbe(process.argv[2] ?? "var/pg17"));
	if (result.ok)
		process.stdout.write(
			`${result.found.bin}\t${result.found.major}\t${result.found.source}\n`,
		);
	else {
		process.stderr.write(`${result.problem}\n`);
		process.exitCode = 1;
	}
}
