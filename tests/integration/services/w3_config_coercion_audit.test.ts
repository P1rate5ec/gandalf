import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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
	auditConfigCoercions,
	prepareServices,
	SCHEDULING_NOT_READY_LINE,
	SchedulingNotReady,
} from "../../../src/services/config_audit.js";
import {
	auditRows,
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "./support.js";

/*
 * Wave 3, task 2a: the start-up audit of coerced configuration values, and the scheduling
 * start-up refusal (W3P-5). No value is coerced by this task, so a configuration that carries a
 * note is built here by hand.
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

/** The input of a start, with a `load` that hands back `config` and records the path it was asked for. */
function start(config: BusinessConfig, serves_real_calls: boolean) {
	return {
		db: deps.db,
		clock: deps.clock,
		ids: deps.ids,
		config_path: "/nowhere/business.yaml",
		serves_real_calls,
		warn: (line: string) => {
			warnings.push(line);
		},
		load: (path: string) => {
			loaded.push(path);
			return config;
		},
	};
}

const allAuditRows = () => deps.db.select().from(auditEvents);

describe("W3 2a: auditConfigCoercions", () => {
	test("auditConfigCoercions writes one row per note", async () => {
		const config = withNotes({}, NOTE_A, NOTE_B);
		expect(await auditConfigCoercions({ ...deps, config })).toBe(2);
		const rows = await auditRows(deps.db, ACTION);
		expect(rows.map((row) => row.data)).toEqual([NOTE_A, NOTE_B]);
		for (const row of rows) {
			expect(row.actorType).toBe("system");
			expect(row.actorId).toBeNull();
			expect(row.callId).toBeNull();
			expect(row.at).toEqual(START);
		}
		expect(await allAuditRows()).toHaveLength(2);
	});

	test("no note, no row", async () => {
		expect(await auditConfigCoercions(deps)).toBe(0);
		expect(await allAuditRows()).toHaveLength(0);
	});
});

describe("W3 2a: prepareServices", () => {
	test("prepareServices audits and warns once, naming paths and no value", async () => {
		const config = withNotes({}, NOTE_A, NOTE_B);
		const services = await prepareServices(start(config, true));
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
		const services = await prepareServices(start(config, true));
		expect(services.config).toBe(config);
		expect(await allAuditRows()).toHaveLength(0);
		expect(warnings).toEqual([]);
	});

	test("without `load`, the file at config_path is read; a file that cannot be read stops the start", async () => {
		const dir = mkdtempSync(join(tmpdir(), "nick-w3-2a-"));
		try {
			const path = join(dir, "business.yaml");
			writeFileSync(path, "business:\n  name: From The File\n");
			const { load: _load, ...input } = start(parseBusinessConfig({}), true);
			const services = await prepareServices({ ...input, config_path: path });
			expect(services.config.business.name).toBe("From The File");
			expect(services.config.coerced).toEqual([]);
			await expect(
				prepareServices({ ...input, config_path: join(dir, "absent.yaml") }),
			).rejects.toBeInstanceOf(ConfigError);
			expect(await allAuditRows()).toHaveLength(0);
			expect(warnings).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("W3 2a: the scheduling start-up refusal (W3P-5)", () => {
	test("the call server refuses to start with scheduling enabled", async () => {
		// The configuration also carries a note: the refusal comes before any audit row.
		const config = withNotes(SCHEDULING_CONFIG, NOTE_A);
		const refused = await prepareServices(start(config, true)).then(
			() => undefined,
			(error: unknown) => error,
		);
		expect(refused).toBeInstanceOf(SchedulingNotReady);
		expect(refused).toBeInstanceOf(Error);
		expect((refused as Error).message).toBe(SCHEDULING_NOT_READY_LINE);
		expect((refused as Error).name).toBe("SchedulingNotReady");
		expect(await allAuditRows()).toHaveLength(0);
		expect(warnings).toEqual([]);
	});

	test("the call server starts with scheduling disabled", async () => {
		const raw = {
			...SCHEDULING_CONFIG,
			scheduling: { ...SCHEDULING_CONFIG.scheduling, enabled: false },
		};
		const config = parseBusinessConfig(raw);
		const services = await prepareServices(start(config, true));
		expect(services.config).toBe(config);
		expect(warnings).toEqual([]);
	});

	test("the chat starts with scheduling enabled and warns once with the line", async () => {
		const config = parseBusinessConfig(SCHEDULING_CONFIG);
		const services = await prepareServices(start(config, false));
		expect(services.config).toBe(config);
		expect(services.config.scheduling.enabled).toBe(true);
		expect(warnings).toEqual([SCHEDULING_NOT_READY_LINE]);
		expect(await allAuditRows()).toHaveLength(0);
	});

	test("the chat with scheduling enabled still audits a coerced value, after the scheduling warning", async () => {
		const config = withNotes(SCHEDULING_CONFIG, NOTE_A);
		await prepareServices(start(config, false));
		expect(warnings).toHaveLength(2);
		expect(warnings[0]).toBe(SCHEDULING_NOT_READY_LINE);
		expect(warnings[1]).toContain(NOTE_A.path);
		expect(await auditRows(deps.db, ACTION)).toHaveLength(1);
	});

	test("the line is one line that names the setting, the file and the change to make", () => {
		expect(SCHEDULING_NOT_READY_LINE).not.toMatch(/[\r\n]/);
		expect(SCHEDULING_NOT_READY_LINE).toContain("scheduling.enabled to true");
		expect(SCHEDULING_NOT_READY_LINE).toContain(
			"Set scheduling.enabled to false in config/business/business.yaml",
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

function sourceFilesUnder(dir: string): string[] {
	return readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
		.filter((file) => file.endsWith(".ts"))
		.map((file) => join(dir, file));
}

describe("W3 2a: the guard is on the real entrypoints (by reading source; SBR-7)", () => {
	const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

	test("brain and chat start through prepareServices, and only the brain serves real calls", () => {
		const brain = read("src/cli/brain_server.ts");
		const chat = read("src/cli/chat.ts");
		for (const source of [brain, chat]) {
			// Neither reads the configuration by itself: no way around the refusal and the audit.
			expect(source).not.toMatch(/loadBusinessConfig|parseBusinessConfig/);
			expect(source).not.toMatch(/\bconfig\s*:/);
		}
		expect(onlyCallOf(brain, "prepareServices")).toMatch(
			/\bserves_real_calls: true,/,
		);
		expect(onlyCallOf(chat, "prepareServices")).toMatch(
			/\bserves_real_calls: false,/,
		);
		// What the brain app and the chat are given is what prepareServices returned.
		expect(brain).toMatch(/const services = await prepareServices\(/);
		expect(onlyCallOf(brain, "buildBrainApp")).toMatch(/^\s*\{\s*services,/);
		expect(chat).toMatch(/const services = await prepareServices\(/);
		expect(onlyCallOf(chat, "return await runChat")).toMatch(
			/^\s*\{\s*services,/,
		);
		// The brain's own command is wrapped by the step that prints the refusal.
		expect(brain).toMatch(
			/await runCli\(\s*"brain",\s*refuseSchemaBehind\("brain", refuseSchedulingNotReady\(main\)\),?\s*\)/,
		);
	});

	test("no other file under src/ builds the brain app", () => {
		const builders = sourceFilesUnder("src").filter((path) =>
			/(?<!function )\bbuildBrainApp\(/.test(read(path)),
		);
		expect(builders).toEqual(["src/cli/brain_server.ts"]);
	});
});
