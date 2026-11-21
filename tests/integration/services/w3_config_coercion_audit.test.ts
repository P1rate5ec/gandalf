import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { refuseSchedulingNotReady } from "../../../src/cli/brain_server.js";
import {
	type BusinessConfig,
	type CoercionNote,
	ConfigError,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { auditEvents } from "../../../src/db/schema.js";
import {
	CoercionNoteRefused,
	loadCallConfig,
	prepareServices,
	SCHEDULING_NOT_READY_LINE,
	SchedulingNotReady,
} from "../../../src/services/config_audit.js";
import {
	auditRows,
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "./support.js";

/*
 * Wave 3, task 2a: the configuration check of a command that runs calls (the scheduling
 * start-up refusal, W3P-5), and the start-up audit of coerced values. No value is coerced by
 * this task, so a configuration that carries a note is built here by hand.
 * What a note may put in the audit trail is in w3_config_coercion_rows.test.ts.
 * The real entrypoints are driven in tests/integration/cli/w3_brain_start.test.ts and
 * w3_chat_start.test.ts.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const ACTION = "config_value_coerced";

const NOTE_A: CoercionNote = {
	path: "scheduling.self_service_changes",
	from: "caller_id_match",
	to: "owner_task_only",
};
const NOTE_B: CoercionNote = {
	path: "messaging.enabled",
	from: "true",
	to: "false",
};

const withNotes = (
	raw: unknown,
	...coerced: CoercionNote[]
): BusinessConfig => ({ ...parseBusinessConfig(raw), coerced });

let deps: TestDeps;
let warnings: string[];
let loaded: string[];
beforeEach(async () => {
	deps = await createTestDeps();
	warnings = [];
	loaded = [];
});
afterEach(async () => {
	await deps.close();
});

const warn = (line: string) => {
	warnings.push(line);
};

/** Checks `config` as the configuration of a start (a `load` that hands it back). */
function check(config: BusinessConfig, serves_real_calls: boolean) {
	return loadCallConfig({
		config_path: "/nowhere/business.yaml",
		serves_real_calls,
		warn,
		load: (path) => {
			loaded.push(path);
			return config;
		},
	});
}

/** The two steps of a start in a row, as the chat runs them. */
function start(config: BusinessConfig, serves_real_calls: boolean) {
	return prepareServices({
		db: deps.db,
		clock: deps.clock,
		ids: deps.ids,
		config: check(config, serves_real_calls),
		warn,
	});
}

const allAuditRows = () => deps.db.select().from(auditEvents);

describe("W3 2a: prepareServices", () => {
	test("prepareServices audits and warns once, naming paths and no value", async () => {
		const config = withNotes({}, NOTE_A, NOTE_B);
		const services = await start(config, true);
		expect(services.config).toBe(config);
		expect(services.db).toBe(deps.db);
		expect(services.clock).toBe(deps.clock);
		expect(services.ids).toBe(deps.ids);
		expect(loaded).toEqual(["/nowhere/business.yaml"]);
		expect((await auditRows(deps.db, ACTION)).map((row) => row.data)).toEqual([
			NOTE_A,
			NOTE_B,
		]);
		expect(warnings).toHaveLength(1);
		const [line] = warnings;
		expect(line).toContain(NOTE_A.path);
		expect(line).toContain(NOTE_B.path);
		expect(line).toContain(ACTION);
		expect(line).not.toMatch(/\n/);
		for (const value of [NOTE_A.from, NOTE_A.to])
			expect(line).not.toContain(value);
	});

	test("prepareServices writes no row and no warning for a clean file", async () => {
		const config = parseBusinessConfig({ business: { name: "Test Builders" } });
		const services = await start(config, true);
		expect(services.config).toBe(config);
		expect(await allAuditRows()).toHaveLength(0);
		expect(warnings).toEqual([]);
	});

	test("a start whose note is refused gets no services and no warning", async () => {
		const config = withNotes({}, { ...NOTE_A, to: "4165550199" });
		await expect(start(config, true)).rejects.toBeInstanceOf(
			CoercionNoteRefused,
		);
		expect(warnings).toEqual([]);
		expect(await allAuditRows()).toHaveLength(0);
	});

	test("prepareServices refuses a configuration that loadCallConfig did not check, whatever it holds", async () => {
		for (const config of [
			parseBusinessConfig({}),
			parseBusinessConfig(SCHEDULING_CONFIG),
			withNotes({}, NOTE_A),
			// A copy of a checked configuration is not the checked one.
			{ ...check(parseBusinessConfig({}), true) },
		]) {
			await expect(
				prepareServices({
					db: deps.db,
					clock: deps.clock,
					ids: deps.ids,
					config,
					warn,
				}),
			).rejects.toThrow(
				"prepareServices: the configuration was not checked by loadCallConfig",
			);
		}
		expect(await allAuditRows()).toHaveLength(0);
		expect(warnings).toEqual([]);
	});
});

describe("W3 2a: loadCallConfig, the scheduling start-up refusal (W3P-5)", () => {
	test("the call server refuses to start with scheduling enabled", () => {
		// It needs no database: it is decided before a lock is taken or a database opened.
		const config = withNotes(SCHEDULING_CONFIG, NOTE_A);
		let refused: unknown;
		try {
			check(config, true);
		} catch (error) {
			refused = error;
		}
		expect(refused).toBeInstanceOf(SchedulingNotReady);
		expect(refused).toBeInstanceOf(Error);
		expect((refused as Error).message).toBe(SCHEDULING_NOT_READY_LINE);
		expect((refused as Error).name).toBe("SchedulingNotReady");
		expect(warnings).toEqual([]);
	});

	test("a refused configuration cannot be given to prepareServices afterwards", async () => {
		const config = withNotes(SCHEDULING_CONFIG, NOTE_A);
		expect(() => check(config, true)).toThrow(SchedulingNotReady);
		await expect(
			prepareServices({
				db: deps.db,
				clock: deps.clock,
				ids: deps.ids,
				config,
				warn,
			}),
		).rejects.toThrow(/was not checked by loadCallConfig/);
		expect(await allAuditRows()).toHaveLength(0);
	});

	test("the call server starts with scheduling disabled", async () => {
		const raw = {
			...SCHEDULING_CONFIG,
			scheduling: { ...SCHEDULING_CONFIG.scheduling, enabled: false },
		};
		const config = parseBusinessConfig(raw);
		expect(check(config, true)).toBe(config);
		expect((await start(config, true)).config).toBe(config);
		expect(warnings).toEqual([]);
	});

	test("the chat starts with scheduling enabled and warns once with the line", async () => {
		const config = parseBusinessConfig(SCHEDULING_CONFIG);
		const services = await start(config, false);
		expect(services.config).toBe(config);
		expect(services.config.scheduling.enabled).toBe(true);
		expect(warnings).toEqual([SCHEDULING_NOT_READY_LINE]);
		expect(await allAuditRows()).toHaveLength(0);
	});

	test("the chat with scheduling enabled still audits a coerced value, after the scheduling warning", async () => {
		const config = withNotes(SCHEDULING_CONFIG, NOTE_A);
		await start(config, false);
		expect(warnings).toHaveLength(2);
		expect(warnings[0]).toBe(SCHEDULING_NOT_READY_LINE);
		expect(warnings[1]).toContain(NOTE_A.path);
		expect(await auditRows(deps.db, ACTION)).toHaveLength(1);
	});

	test("without `load`, the file at config_path is read; a file that cannot be read stops the start", () => {
		const dir = mkdtempSync(join(tmpdir(), "nick-w3-2a-"));
		try {
			const path = join(dir, "business.yaml");
			writeFileSync(path, "business:\n  name: From The File\n");
			const input = { serves_real_calls: true, warn };
			const config = loadCallConfig({ ...input, config_path: path });
			expect(config.business.name).toBe("From The File");
			expect(config.coerced).toEqual([]);
			expect(() =>
				loadCallConfig({ ...input, config_path: join(dir, "absent.yaml") }),
			).toThrow(ConfigError);
			expect(warnings).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the line is two sentences on one line: what is wrong and why, then the change to make", () => {
		expect(SCHEDULING_NOT_READY_LINE).toBe(
			"The business configuration sets scheduling.enabled to true, but the call server must not take bookings yet: appointment types are not built, so a real call would book any appointment without the owner's rule for it. Set scheduling.enabled to false in config/business/business.yaml.",
		);
	});

	test("the runbook quotes the refusal the brain prints, word for word", () => {
		const runbook = readFileSync(
			join(ROOT, "docs/runbooks/operations.md"),
			"utf8",
		).replace(/\s+/g, " ");
		expect(runbook).toContain(
			`"brain: refusing to start. ${SCHEDULING_NOT_READY_LINE}"`,
		);
	});
});

describe("W3 2a: the brain prints the refusal and exits 1", () => {
	const run = async (main: () => Promise<void>) => {
		const err: string[] = [];
		const exits: number[] = [];
		const outcome = await refuseSchedulingNotReady(
			main,
			(text) => {
				err.push(text);
			},
			async (code) => {
				exits.push(code);
			},
		)().then(
			() => "returned" as const,
			(error: unknown) => error,
		);
		return { err, exits, outcome };
	};

	test("a start refused for scheduling prints the one fixed line and exits 1", async () => {
		const { err, exits, outcome } = await run(async () => {
			throw new SchedulingNotReady();
		});
		expect(err).toEqual([
			`brain: refusing to start. ${SCHEDULING_NOT_READY_LINE}\n`,
		]);
		expect(exits).toEqual([1]);
		expect(outcome).toBe("returned");
	});

	test("any other failure is passed on untouched, and a clean start prints nothing", async () => {
		const failure = new Error("something else");
		const failed = await run(async () => {
			throw failure;
		});
		expect(failed.outcome).toBe(failure);
		expect(failed.err).toEqual([]);
		expect(failed.exits).toEqual([]);
		const clean = await run(async () => {});
		expect(clean).toEqual({ err: [], exits: [], outcome: "returned" });
	});
});

/** The text between the parentheses of the one call of `name(` in `source`. */
function onlyCallOf(source: string, name: string): string {
	const first = source.indexOf(`${name}(`);
	expect(first, `${name}( is called`).toBeGreaterThanOrEqual(0);
	expect(source.indexOf(`${name}(`, first + 1), `one ${name}( only`).toBe(-1);
	let depth = 0;
	for (let at = first + name.length; at < source.length; at++) {
		if (source[at] === "(") depth++;
		if (source[at] === ")" && --depth === 0)
			return source.slice(first + name.length + 1, at);
	}
	throw new Error(`the call of ${name}( is never closed`);
}

/*
 * The second line of defence, by reading source. It can be fooled by text (review T2A-1); what
 * holds the guard is the real-entrypoint tests (tests/integration/cli/w3_brain_start.test.ts,
 * w3_chat_start.test.ts) and the import-boundary rule brain-app-only-from-brain-cli.
 */
describe("W3 2a: the guard is on the real entrypoints (by reading source)", () => {
	const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

	test("brain and chat check the configuration with loadCallConfig, and only the brain serves real calls", () => {
		const brain = read("src/cli/brain_server.ts");
		const chat = read("src/cli/chat.ts");
		for (const source of [brain, chat]) {
			// Neither reads the configuration by itself: no way around the refusal and the audit.
			expect(source).not.toMatch(/loadBusinessConfig|parseBusinessConfig/);
			expect(onlyCallOf(source, "loadCallConfig")).toMatch(
				/\bconfig_path: DEFAULT_BUSINESS_CONFIG_PATH,/,
			);
			expect(source).toMatch(/const services = await prepareServices\(/);
		}
		expect(onlyCallOf(brain, "loadCallConfig")).toMatch(
			/\bserves_real_calls: true,/,
		);
		expect(onlyCallOf(chat, "loadCallConfig")).toMatch(
			/\bserves_real_calls: false,/,
		);
		// What the brain app and the chat are given is what prepareServices returned.
		expect(onlyCallOf(brain, "buildBrainApp")).toMatch(/^\s*\{\s*services,/);
		expect(onlyCallOf(chat, "return await runChat")).toMatch(
			/^\s*\{\s*services,/,
		);
		// The brain's own command is wrapped by the step that prints the refusal.
		expect(brain).toMatch(
			/await runCli\(\s*"brain",\s*refuseSchemaBehind\("brain", refuseSchedulingNotReady\(main\)\),?\s*\)/,
		);
	});
});
