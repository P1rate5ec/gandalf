// Wave 3, task 2a, fix round 1 (review T2A-1, T2A-2, T2A-3, T2A-5, T2A-8): the REAL top level of
// src/cli/brain_server.ts, in this process. The module is imported with process.argv[1] naming
// it, so its own last statement runs: runCli, both refusal wrappers, main and serve, with the
// real spool adapter on a temporary directory, the real openDatabase on an embedded database in
// a temporary directory, the real configuration loader and the real flushAndExit.
//
// Replaced, and why (vi.mock): the model resolver (a real one needs a provider key);
// DEFAULT_BUSINESS_CONFIG_PATH (a file of the test's own) and, for one test, the loader's result
// (a coerced value cannot come from a file yet); buildBrainApp (a stub whose `listen` never
// listens, so no server is started); openDatabase (the real one, recorded); process.exit and the
// two writes (observed). BRAIN_API_TOKEN is a fixed placeholder; nothing listens with it.
// This is not a child process: the stop sequence stays unproved (SBR-7).
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CoercionNote } from "../../../src/config/business.js";
import { SCHEDULING_NOT_READY_LINE } from "../../../src/services/config_audit.js";

const state = vi.hoisted(() => ({
	configPath: "",
	notes: [] as { path: string; from: string; to: string }[],
	events: [] as string[],
	auditData: [] as unknown[],
}));

vi.mock("../../../src/cli/live_model.js", async (original) => ({
	...(await original<object>()),
	resolveLiveModel: () => ({
		ok: true,
		client: {},
		provider: "none-for-this-test",
		timeout_ms: 1,
		reply_judge: {},
		reply_judge_timeout_ms: 1,
	}),
}));

vi.mock("../../../src/config/business.js", async (original) => {
	const real =
		await original<typeof import("../../../src/config/business.js")>();
	return {
		...real,
		get DEFAULT_BUSINESS_CONFIG_PATH() {
			return state.configPath;
		},
		loadBusinessConfig: (path?: string) => {
			const config = real.loadBusinessConfig(path);
			return state.notes.length === 0
				? config
				: { ...config, coerced: state.notes };
		},
	};
});

interface Queryable {
	execute(query: unknown): Promise<{ rows: { data: unknown }[] }>;
}

vi.mock("../../../src/http/brain/app.js", async (original) => ({
	...(await original<object>()),
	buildBrainApp: (deps: { services: { db: Queryable } }) => {
		state.events.push("app:built");
		return {
			close: async () => {
				state.events.push("app:close");
			},
			listen: async () => {
				state.events.push("app:listen");
				// What the start wrote before it would have listened.
				const found = await deps.services.db.execute(
					sql`select data from audit_events where action = 'config_value_coerced' order by id`,
				);
				state.auditData = found.rows.map((row) => row.data);
				throw new Error("this test never listens");
			},
		};
	},
}));

vi.mock("../../../src/cli/open_database.js", async (original) => {
	const real =
		await original<typeof import("../../../src/cli/open_database.js")>();
	return {
		...real,
		openDatabase: async (...args: Parameters<typeof real.openDatabase>) => {
			state.events.push("db:open");
			const handle = await real.openDatabase(...args);
			const close = handle.close.bind(handle);
			handle.close = async () => {
				state.events.push("db:close");
				await close();
			};
			return handle;
		},
	};
});

const ENTRY_URL = new URL("../../../src/cli/brain_server.ts", import.meta.url)
	.href;
const ENTRY = fileURLToPath(ENTRY_URL);
const SENTINEL = "SENTINEL-4165550199";
const SCHEDULING_ON = `business:
  name: ${SENTINEL} Builders
locale:
  timezone: America/Toronto
scheduling:
  enabled: true
  weekly:
    - { day: 1, open: '09:00', close: '17:00' }
`;
const SCHEDULING_OFF = SCHEDULING_ON.replace("enabled: true", "enabled: false");

/** Four keys that are somebody's text (review T2A-11), joined at run time: none is a credential. */
const HOSTILE_KEYS = [
	"4165550199",
	["AKIA", "IOSFODNN7", "EXAMPLE"].join(""),
	`jane-doe-${SENTINEL}`,
	["sk", "live", `${SENTINEL}4eC39Hq`].join("_"),
];
const HOSTILE_KEYS_YAML = `${HOSTILE_KEYS.map((key) => `"${key}": 1`).join("\n")}\nscheduling:\n  "${HOSTILE_KEYS[1]}": 1\n`;

let root: string | undefined;
let runs = 0;
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	if (root !== undefined) rmSync(root, { recursive: true, force: true });
	root = undefined;
});

/** Runs `pnpm brain`'s own top level on `yaml` (null: the file does not exist). */
async function runBrain(yaml: string | null, notes: CoercionNote[] = []) {
	root = mkdtempSync(join(tmpdir(), "nick-w3-2a-brain-"));
	const spool = join(root, "spool");
	const data = join(root, "pglite");
	state.configPath = join(root, "business.yaml");
	state.notes = notes;
	state.events = [];
	state.auditData = [];
	if (yaml !== null) writeFileSync(state.configPath, yaml);
	vi.stubEnv("SPOOL_DIR", spool);
	vi.stubEnv("PGLITE_DATA_DIR", data);
	vi.stubEnv("BRAIN_API_TOKEN", "placeholder-for-this-test-not-a-secret");
	vi.stubEnv("LOG_LEVEL", "info");
	vi.stubEnv("DATABASE_URL", "");
	vi.stubEnv("DATABASE_MIGRATE", "");
	const out: string[] = [];
	const err: string[] = [];
	const exits: unknown[] = [];
	const atExit: { lock: boolean; spool: boolean; data: boolean }[] = [];
	const writer =
		(lines: string[], name: string) => (text: unknown, done?: unknown) => {
			if (String(text) !== "") {
				lines.push(String(text));
				state.events.push(`${name}:line`);
			}
			if (typeof done === "function") done();
			return true;
		};
	vi.spyOn(process.stdout, "write").mockImplementation(
		writer(out, "stdout") as never,
	);
	vi.spyOn(process.stderr, "write").mockImplementation(
		writer(err, "stderr") as never,
	);
	vi.spyOn(process, "exit").mockImplementation(((code: unknown) => {
		exits.push(code);
		state.events.push(`exit:${String(code)}`);
		atExit.push({
			lock: existsSync(join(spool, "brain.lock")),
			spool: existsSync(spool),
			data: existsSync(data),
		});
		return undefined;
	}) as never);
	const argv1 = process.argv[1];
	const exitCodeBefore = process.exitCode;
	process.argv[1] = ENTRY;
	try {
		// A new query each time: the entry module's top level runs again, and every module it
		// imports stays the one instance a real process has (so `instanceof` means what it means).
		await import(/* @vite-ignore */ `${ENTRY_URL}?run=${++runs}`);
	} finally {
		process.argv[1] = argv1 as string;
		process.exitCode = exitCodeBefore ?? 0;
		vi.restoreAllMocks();
	}
	return { out, err, exits, atExit, events: [...state.events] };
}

describe("W3 2a: pnpm brain and the business configuration, through the real top level", () => {
	test("with scheduling enabled: the one line on stderr, exit 1, and nothing was touched (no spool directory, no lock, no database, no app)", async () => {
		const run = await runBrain(SCHEDULING_ON);
		expect(run.err).toEqual([
			`brain: refusing to start. ${SCHEDULING_NOT_READY_LINE}\n`,
		]);
		expect(run.out).toEqual([]);
		expect(run.exits).toEqual([1]);
		// Refused before any side effect: the line, then the exit, and nothing else happened.
		expect(run.events).toEqual(["stderr:line", "exit:1"]);
		expect(run.atExit).toEqual([{ lock: false, spool: false, data: false }]);
	});

	test("with scheduling disabled the same start opens the database, builds the app and reaches listen", async () => {
		const run = await runBrain(SCHEDULING_OFF);
		const steps = run.events.filter((event) => !event.startsWith("std"));
		expect(steps.slice(0, 3)).toEqual(["db:open", "app:built", "app:listen"]);
		expect(run.events).toContain("db:close");
		// The stub's `listen` fails by design; that failure is what is printed, never the refusal.
		expect(run.err[0]).toBe("brain: failed: Error\n");
		expect(run.err.join("")).not.toContain("refusing to start");
		expect(run.exits).toEqual([1]);
		expect(run.atExit).toEqual([{ lock: false, spool: true, data: true }]);
		expect(state.auditData).toEqual([]);
	});

	test("a coerced value is audited before the brain listens and the warning is really logged (T2A-5)", async () => {
		const note: CoercionNote = {
			path: "scheduling.self_service_changes",
			from: "caller_id_match",
			to: "owner_task_only",
		};
		const run = await runBrain(SCHEDULING_OFF, [note]);
		expect(run.events).toContain("app:listen");
		expect(state.auditData).toEqual([note]);
		const logged = run.out
			.map((line) => JSON.parse(line) as Record<string, unknown>)
			.filter((entry) => entry.event === "business_config_warning");
		expect(logged).toHaveLength(1);
		expect(logged[0]?.level).toBe("warn");
		expect(logged[0]?.msg).toBe(
			"The business configuration has settings that were replaced by a stricter value (each is in the audit trail as config_value_coerced): scheduling.self_service_changes.",
		);
	});

	test("a configuration that is not valid: one line naming the file and the paths, exit 1, nothing touched, no value and no stack frame (T2A-8)", async () => {
		const run = await runBrain(
			`scheduling:\n  enabled: ${SENTINEL}\nbogus_key: ${SENTINEL}\n`,
		);
		expect(run.err).toEqual([
			"brain: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: bogus_key, scheduling.enabled.\n",
		]);
		expect(run.out).toEqual([]);
		expect(run.exits).toEqual([1]);
		expect(run.events).toEqual(["stderr:line", "exit:1"]);
		expect(run.atExit).toEqual([{ lock: false, spool: false, data: false }]);
	});

	test("unknown keys that are somebody's text are never printed as typed (T2A-11)", async () => {
		const run = await runBrain(HOSTILE_KEYS_YAML);
		expect(run.err).toEqual([
			"brain: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: (key), scheduling.(key).\n",
		]);
		expect(run.out).toEqual([]);
		expect(run.exits).toEqual([1]);
		expect(run.atExit).toEqual([{ lock: false, spool: false, data: false }]);
	});

	test("a configuration file that is missing: one line, exit 1, nothing touched", async () => {
		const run = await runBrain(null);
		expect(run.err).toEqual([
			"brain: the business configuration file business.yaml cannot be read, so the command did not start. Check that the file exists and that this user may read it.\n",
		]);
		expect(run.out).toEqual([]);
		expect(run.exits).toEqual([1]);
		expect(run.events).toEqual(["stderr:line", "exit:1"]);
		expect(run.atExit).toEqual([{ lock: false, spool: false, data: false }]);
	});
});
