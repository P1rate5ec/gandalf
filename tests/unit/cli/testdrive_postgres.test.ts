// The test drive finds its PostgreSQL tools on macOS, Linux and Windows, and a cluster starts
// only with the major version that made it.
import { describe, expect, test } from "vitest";
import {
	openCommand,
	planEnvironments,
	shellValue,
	tsxCommand,
} from "../../../src/cli/testdrive.js";
import {
	listenersCommand,
	parentsCommand,
} from "../../../src/cli/testdrive_ports.js";
import {
	findPgBin,
	type PgProbe,
	parseMajor,
	pgBinCandidates,
	pgTool,
	pgUser,
} from "../../../src/cli/testdrive_postgres.js";

/** A machine with these bin folders (folder -> major version) and nothing else. */
function machine(
	bins: Record<string, number>,
	options: {
		platform?: NodeJS.Platform;
		env?: Record<string, string | undefined>;
		pgConfig?: string;
		folders?: Record<string, string[]>;
		clusterMajor?: number;
	} = {},
): PgProbe {
	const platform = options.platform ?? "linux";
	const ctl = new Map(
		Object.entries(bins).map(([bin, major]) => [
			pgTool(bin, "pg_ctl", platform),
			major,
		]),
	);
	return {
		env: options.env ?? { PATH: "/usr/bin:/bin" },
		platform,
		exists: (path) => ctl.has(path),
		list: (folder) => options.folders?.[folder] ?? [],
		run: (command, args) => {
			if (command.startsWith("pg_config") && args[0] === "--bindir")
				return options.pgConfig === undefined
					? undefined
					: `${options.pgConfig}\n`;
			const major = ctl.get(command);
			return major !== undefined && args[0] === "--version"
				? `pg_ctl (PostgreSQL) ${major}.3\n`
				: undefined;
		},
		clusterMajor: options.clusterMajor,
	};
}

describe("reading a version", () => {
	test.each([
		["pg_ctl (PostgreSQL) 16.11 (Ubuntu 16.11-0ubuntu0.24.04.1)", 16],
		["pg_ctl (PostgreSQL) 17.2 (Homebrew)", 17],
		["pg_ctl (PostgreSQL) 18beta1", 18],
	])("%s is %i", (line, major) => expect(parseMajor(line)).toBe(major));
	test.each([undefined, "", "postgres 16"])("%s is not a version", (line) =>
		expect(parseMajor(line)).toBeUndefined(),
	);
});

describe("GANDALF_PG_BIN", () => {
	test("is used as given, ahead of everything else", () => {
		const found = findPgBin(
			machine(
				{ "/custom/bin": 16, "/usr/lib/postgresql/17/bin": 17 },
				{
					env: { GANDALF_PG_BIN: "/custom/bin", PATH: "" },
					pgConfig: "/usr/lib/postgresql/17/bin",
				},
			),
		);
		expect(found).toEqual({
			ok: true,
			found: { bin: "/custom/bin", source: "GANDALF_PG_BIN", major: 16 },
		});
	});
	test("a wrong folder is refused by name, never passed over", () => {
		const found = findPgBin(
			machine(
				{ "/usr/lib/postgresql/16/bin": 16 },
				{
					env: { GANDALF_PG_BIN: "/nowhere", PATH: "" },
					folders: { "/usr/lib/postgresql": ["16"] },
				},
			),
		);
		expect(found.ok).toBe(false);
		if (!found.ok) expect(found.problem).toContain("GANDALF_PG_BIN");
	});
	test("a version other than the cluster's is refused", () => {
		const found = findPgBin(
			machine(
				{ "/custom/bin": 16 },
				{ env: { GANDALF_PG_BIN: "/custom/bin" }, clusterMajor: 17 },
			),
		);
		expect(found.ok).toBe(false);
		if (!found.ok) expect(found.problem).toMatch(/made with 17/);
	});
});

describe("the order of the search", () => {
	test("pg_config comes first, then PATH", () => {
		const probe = machine(
			{ "/opt/pg/bin": 16, "/usr/local/pgsql/bin": 17 },
			{
				env: { PATH: "/usr/bin:/usr/local/pgsql/bin" },
				pgConfig: "/opt/pg/bin",
			},
		);
		expect(pgBinCandidates(probe).map((c) => c.source)).toEqual([
			"pg_config",
			"PATH",
		]);
		const found = findPgBin(probe);
		expect(found.ok && found.found.bin).toBe("/opt/pg/bin");
	});
	test("on Linux the distribution folders, highest version first", () => {
		const found = findPgBin(
			machine(
				{
					"/usr/lib/postgresql/15/bin": 15,
					"/usr/lib/postgresql/16/bin": 16,
				},
				{ folders: { "/usr/lib/postgresql": ["15", "16", "README"] } },
			),
		);
		expect(found).toEqual({
			ok: true,
			found: {
				bin: "/usr/lib/postgresql/16/bin",
				source: "system",
				major: 16,
			},
		});
	});
	test("on Linux the PGDG folders of Red Hat systems", () => {
		const found = findPgBin(
			machine(
				{ "/usr/pgsql-17/bin": 17 },
				{ folders: { "/usr": ["bin", "pgsql-17", "pgsql-x"] } },
			),
		);
		expect(found.ok && found.found.bin).toBe("/usr/pgsql-17/bin");
	});
	test("on a Mac the Homebrew postgresql@17 is still found with nothing on PATH", () => {
		const found = findPgBin(
			machine(
				{ "/opt/homebrew/opt/postgresql@17/bin": 17 },
				{ platform: "darwin", env: { PATH: "/usr/bin:/bin" } },
			),
		);
		expect(found).toEqual({
			ok: true,
			found: {
				bin: "/opt/homebrew/opt/postgresql@17/bin",
				source: "Homebrew",
				major: 17,
			},
		});
	});
	test("on a Mac an older pg_config does not take an existing 17 cluster", () => {
		const found = findPgBin(
			machine(
				{
					"/opt/homebrew/opt/postgresql@14/bin": 14,
					"/opt/homebrew/opt/postgresql@17/bin": 17,
				},
				{
					platform: "darwin",
					pgConfig: "/opt/homebrew/opt/postgresql@14/bin",
					clusterMajor: 17,
				},
			),
		);
		expect(found.ok && found.found.bin).toBe(
			"/opt/homebrew/opt/postgresql@17/bin",
		);
	});
	test("on Windows the EDB installer's folders under Program Files", () => {
		const found = findPgBin(
			machine(
				{ "C:\\Program Files\\PostgreSQL\\17\\bin": 17 },
				{
					platform: "win32",
					env: { Path: "C:\\Windows", ProgramFiles: "C:\\Program Files" },
					folders: { "C:\\Program Files\\PostgreSQL": ["16", "17"] },
				},
			),
		);
		expect(found.ok && found.found.bin).toBe(
			"C:\\Program Files\\PostgreSQL\\17\\bin",
		);
	});
	test("on Windows PATH is split at semicolons", () => {
		const bin = "C:\\pg\\bin";
		const candidates = pgBinCandidates(
			machine(
				{ [bin]: 16 },
				{ platform: "win32", env: { Path: `C:\\Windows;${bin}` } },
			),
		);
		expect(candidates[0]).toEqual({ bin, source: "PATH" });
	});
});

describe("versions", () => {
	test("an existing cluster takes the tools of its own major version", () => {
		const found = findPgBin(
			machine(
				{ "/usr/lib/postgresql/17/bin": 17, "/usr/lib/postgresql/16/bin": 16 },
				{
					folders: { "/usr/lib/postgresql": ["16", "17"] },
					clusterMajor: 16,
				},
			),
		);
		expect(found.ok && found.found.major).toBe(16);
	});
	test("no tools of the cluster's version is a named refusal", () => {
		const found = findPgBin(
			machine(
				{ "/usr/lib/postgresql/16/bin": 16 },
				{ folders: { "/usr/lib/postgresql": ["16"] }, clusterMajor: 17 },
			),
		);
		expect(found.ok).toBe(false);
		if (!found.ok) expect(found.problem).toMatch(/PostgreSQL 17.*found: 16/);
	});
	test("older than 15 is never chosen for a new cluster", () => {
		const found = findPgBin(
			machine({ "/old/bin": 14 }, { pgConfig: "/old/bin" }),
		);
		expect(found.ok).toBe(false);
		if (!found.ok) expect(found.problem).toMatch(/15 or later/);
	});
	test("nothing at all points at the setup script", () => {
		const found = findPgBin(machine({}));
		expect(found.ok).toBe(false);
		if (!found.ok) expect(found.problem).toContain("scripts/setup/setup.sh");
	});
});

describe("the login name", () => {
	test("GANDALF_PG_USER, then USER, then USERNAME", () => {
		expect(pgUser({ GANDALF_PG_USER: "g", USER: "u" }, () => "os")).toBe("g");
		expect(pgUser({ USER: "u", USERNAME: "w" }, () => "os")).toBe("u");
		expect(pgUser({ USERNAME: "w" }, () => "os")).toBe("w");
	});
	test("an empty USER falls to the operating system's name", () => {
		expect(pgUser({ USER: "" }, () => "os")).toBe("os");
		expect(
			pgUser({}, () => {
				throw new Error("no passwd entry");
			}),
		).toBe("postgres");
	});
});

describe("starting and opening on each platform", () => {
	test("children start through tsx's shim, or node and tsx's cli on Windows", () => {
		expect(tsxCommand("darwin")).toEqual({
			command: "node_modules/.bin/tsx",
			prefix: [],
		});
		const win = tsxCommand("win32", "C:\\node\\node.exe");
		expect(win.command).toBe("C:\\node\\node.exe");
		expect(win.prefix[0]).toMatch(
			/node_modules[\\/]tsx[\\/]dist[\\/]cli\.mjs$/,
		);
	});
	test("a Mac opens Chrome as before; others the default browser, no shell", () => {
		const url = "http://127.0.0.1:4320/#token=abc";
		expect(openCommand(url, "darwin")).toEqual({
			command: "open",
			args: ["-a", "Google Chrome", url],
		});
		expect(openCommand(url, "linux")).toEqual({
			command: "xdg-open",
			args: [url],
		});
		const win = openCommand(url, "win32");
		expect(win.command).toBe("rundll32.exe");
		expect(win.args.at(-1)).toBe(url);
	});
	test("who listens is read with lsof and ps, or PowerShell on Windows", () => {
		expect(listenersCommand(4300, "linux")).toEqual([
			"lsof",
			["-nP", "-t", "-iTCP:4300", "-sTCP:LISTEN"],
		]);
		expect(parentsCommand("darwin")).toEqual(["ps", ["-axo", "pid=,ppid="]]);
		const [command, args] = listenersCommand(4300, "win32");
		expect(command).toBe("powershell.exe");
		expect(args.at(-1)).toContain("-LocalPort 4300");
		expect(parentsCommand("win32")[0]).toBe("powershell.exe");
	});
	test("only a real port number reaches the command", () => {
		for (const port of [0, -1, 70_000, 1.5, Number.NaN])
			expect(() => listenersCommand(port, "win32")).toThrow(RangeError);
	});
});

describe("the shell's variables on Windows", () => {
	test("PATH spelt Path is found there, and only there", () => {
		const source = { Path: "C:\\Windows", ANTHROPIC_API_KEY: "k" };
		expect(shellValue(source, "PATH", "win32")).toBe("C:\\Windows");
		expect(shellValue(source, "PATH", "linux")).toBeUndefined();
		expect(shellValue(source, "SystemRoot", "win32")).toBeUndefined();
	});
	test("Windows' system folders reach every child; nothing else is added", () => {
		const plan = planEnvironments(
			{ SystemRoot: "C:\\Windows", TEMP: "C:\\Temp", SECRET_THING: "s" },
			{
				token: "t",
				owner_token: "o",
				site_token: "s1",
				link_secret: "l",
				user: "u",
				voice: true,
				admin: true,
			},
		);
		for (const env of Object.values(plan)) {
			expect(env.SystemRoot).toBe("C:\\Windows");
			expect(env.TEMP).toBe("C:\\Temp");
			expect(Object.values(env)).not.toContain("s");
		}
	});
});
