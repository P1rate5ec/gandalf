// Wave 3 task 3a, carried from the task 2a review:
//
// T2A-7 (ruling): a `config_value_coerced` row is written only when the newest existing row for
// that path differs in `from` or `to`, or when there is none. A restart loop writes nothing new;
// a changed value writes one row. The warning is still given at every start.
//
// T2A-4 and T2A-13 (the closed keyword list): the first real coercion (task 3a's self-service
// setting) is recorded with its own keywords, exactly, for every member of the setting's enum.
//
// Two starts at once: on this test database (PGlite, one connection) the pin is ONE row; the
// PostgreSQL proof is tests/postgres/w3_coercion_race.pgtest.ts (coordinator's ruling 3).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
	type BusinessConfig,
	businessConfigSchema,
	type CoercionNote,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { auditEvents } from "../../../src/db/schema.js";
import {
	auditConfigCoercions,
	COERCION_KEYWORDS,
	CoercionNoteRefused,
	loadCallConfig,
	prepareServices,
} from "../../../src/services/config_audit.js";
import { auditRows, createTestDeps, type TestDeps } from "./support.js";

const ACTION = "config_value_coerced";
const PATH = "scheduling.self_service_changes";
const NOTE: CoercionNote = {
	path: PATH,
	from: "caller_id_match",
	to: "owner_task_only",
};
const OTHER: CoercionNote = {
	path: "messaging.enabled",
	from: "true",
	to: "false",
};
/** The file of task 3a's coercion: the loader itself writes the note. */
const OLD_FILE = { scheduling: { self_service_changes: "caller_id_match" } };

const withNotes = (...coerced: CoercionNote[]): BusinessConfig => ({
	...parseBusinessConfig({}),
	coerced,
});

/** The values a document may hold for the setting, as the schema's input side declares them. */
function inputEnum(): string[] {
	const json = z.toJSONSchema(businessConfigSchema, {
		io: "input",
		unrepresentable: "any",
	}) as {
		properties?: {
			scheduling?: {
				properties?: Record<
					string,
					{ enum?: unknown[]; anyOf?: { const?: unknown }[] }
				>;
			};
		};
	};
	const setting = json.properties?.scheduling?.properties?.self_service_changes;
	const values =
		setting?.enum ?? setting?.anyOf?.map((item) => item.const) ?? [];
	return values.filter((value): value is string => typeof value === "string");
}

let deps: TestDeps;
let warnings: string[];
beforeEach(async () => {
	deps = await createTestDeps();
	warnings = [];
});
afterEach(async () => {
	await deps.close();
});

const audit = (config: BusinessConfig) =>
	auditConfigCoercions({ ...deps, config });
const rows = async () =>
	(await auditRows(deps.db, ACTION)).map((row) => row.data);
const allRows = () => deps.db.select().from(auditEvents);

/** One whole start, as the brain and the chat run it: check the configuration, then prepare. */
function start(config: BusinessConfig) {
	const checked = loadCallConfig({
		config_path: "/nowhere/business.yaml",
		serves_real_calls: true,
		warn: (line) => warnings.push(line),
		load: () => config,
	});
	return prepareServices({
		db: deps.db,
		clock: deps.clock,
		ids: deps.ids,
		config: checked,
		warn: (line) => warnings.push(line),
	});
}

describe("W3 3a (T2A-4): the first real coercion in the audit trail", () => {
	// Kills: a keyword of 3a's coercion missing from the closed list (the row would say
	// `unreadable` for a value the loader itself wrote), or a row with other words.
	test("the loader's own note for the old self-service value is recorded exactly", async () => {
		const config = parseBusinessConfig(OLD_FILE);
		expect(await audit(config)).toBe(1);
		expect(await rows()).toEqual([NOTE]);
		const [row] = await auditRows(deps.db, ACTION);
		expect(row?.actorType).toBe("system");
		expect(row?.callId).toBeNull();
	});

	// Kills: a start that does not audit the loader's note, or warns with a value.
	test("a start with the old value writes the row and warns once with the path only", async () => {
		const services = await start(parseBusinessConfig(OLD_FILE));
		expect(services.config.scheduling.self_service_changes).toBe(
			"owner_task_only",
		);
		expect(await rows()).toEqual([NOTE]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(PATH);
		expect(warnings[0]).not.toContain("caller_id_match");
		expect(warnings[0]).not.toContain("owner_task_only");
	});

	// T2A-13 (coordinator's ruling 4: no test changes the shared keyword list): every member of
	// the setting's input enum, read from the schema itself, is put in a document, loaded and
	// audited, and the row is asserted exactly. A member missing from COERCION_KEYWORDS would be
	// recorded as `unreadable`, which the exact row refuses; a member added to the enum later is
	// walked here without editing this test.
	// Kills: a new enum member coerced with no keyword (a silent `unreadable`); a member coerced to
	// another word; the strict value itself noted.
	test("every member of the setting's input enum loads to owner_task_only with the exact row, or none", async () => {
		const members = inputEnum();
		expect(members).toContain("caller_id_match");
		expect(members).toContain("owner_task_only");
		for (const member of members) {
			const config = parseBusinessConfig({
				scheduling: { self_service_changes: member },
			});
			expect(config.scheduling.self_service_changes, member).toBe(
				"owner_task_only",
			);
			const expected =
				member === "owner_task_only"
					? []
					: [{ path: PATH, from: member, to: "owner_task_only" }];
			expect(config.coerced, member).toEqual(expected);
			expect(COERCION_KEYWORDS.has(member), member).toBe(true);
		}
		for (const member of members)
			await audit(
				parseBusinessConfig({ scheduling: { self_service_changes: member } }),
			);
		expect(await rows()).toEqual(
			members
				.filter((member) => member !== "owner_task_only")
				.map((member) => ({ path: PATH, from: member, to: "owner_task_only" })),
		);
	});
});

describe("W3 3a (T2A-7): a coercion is recorded when it changes, not at every start", () => {
	// Kills: a row at every start (a supervisor's restart loop filling an append-only table).
	test("a second start with the same file writes no new row and returns 0", async () => {
		const config = parseBusinessConfig(OLD_FILE);
		expect(await audit(config)).toBe(1);
		expect(await audit(parseBusinessConfig(OLD_FILE))).toBe(0);
		expect(await rows()).toEqual([NOTE]);
	});

	// Kills: the same, through the whole start; and a warning dropped together with the row (the
	// operator must still be told at every start).
	test("a restart loop of five starts leaves one row, and every start still warns", async () => {
		for (let n = 0; n < 5; n++) {
			deps.clock.advance(60_000);
			await start(parseBusinessConfig(OLD_FILE));
		}
		expect(await rows()).toEqual([NOTE]);
		expect(await allRows()).toHaveLength(1);
		expect(warnings).toHaveLength(5);
		for (const line of warnings) expect(line).toContain(PATH);
	});

	// Kills: "a row exists for this path" taken as "already recorded" (a changed `from` or a
	// changed `to` must each write one row).
	test("a changed from, and a changed to, each write one new row", async () => {
		await audit(withNotes(NOTE));
		expect(await audit(withNotes({ ...NOTE, from: "unset" }))).toBe(1);
		expect(await audit(withNotes({ ...NOTE, from: "unset" }))).toBe(0);
		expect(
			await audit(withNotes({ ...NOTE, from: "unset", to: "false" })),
		).toBe(1);
		expect(await rows()).toEqual([
			NOTE,
			{ ...NOTE, from: "unset" },
			{ ...NOTE, from: "unset", to: "false" },
		]);
	});

	// Kills: a comparison with ANY earlier row of the path instead of the NEWEST (a value changed
	// and changed back would go unrecorded).
	test("a value that changes and changes back is recorded each time", async () => {
		const changed = { ...NOTE, from: "unset" };
		await audit(withNotes(NOTE));
		await audit(withNotes(changed));
		expect(await audit(withNotes(NOTE))).toBe(1);
		expect(await audit(withNotes(NOTE))).toBe(0);
		expect(await rows()).toEqual([NOTE, changed, NOTE]);
	});

	// Kills: one "already recorded" answer for the whole list, and a comparison that ignores the
	// path (another setting with the same words).
	test("each path is compared on its own: a new note beside a recorded one writes only the new one", async () => {
		await audit(withNotes(NOTE));
		expect(await audit(withNotes(NOTE, OTHER))).toBe(1);
		expect(await rows()).toEqual([NOTE, OTHER]);
		const sameWords = { ...NOTE, path: "scheduling.other_setting" };
		expect(await audit(withNotes(NOTE, OTHER, sameWords))).toBe(1);
		expect(await audit(withNotes(sameWords, OTHER, NOTE))).toBe(0);
		expect(await rows()).toEqual([NOTE, OTHER, sameWords]);
	});

	// The frozen task 2a proofs (w3_config_coercion_rows.test.ts, "recorded as the word unreadable")
	// write one row for each of several unreadable values of ONE path on one database. So the
	// ruling is read as: `unreadable` is never "the same as before" (what was typed is not kept,
	// so nobody can tell that it did not change). A keyword `from` is compared; an unreadable one
	// is always recorded.
	// Kills: two different unreadable values treated as one unchanged value (the second, which
	// may be a different mistake in the file, would leave no trace).
	test("a raw value recorded as unreadable is recorded at every start, since it cannot be known unchanged", async () => {
		expect(await audit(withNotes({ ...NOTE, from: "call 416 555 0199" }))).toBe(
			1,
		);
		expect(
			await audit(withNotes({ ...NOTE, from: "another typed text" })),
		).toBe(1);
		expect(await audit(withNotes({ ...NOTE, from: "unreadable" }))).toBe(1);
		expect(await rows()).toEqual([
			{ ...NOTE, from: "unreadable" },
			{ ...NOTE, from: "unreadable" },
			{ ...NOTE, from: "unreadable" },
		]);
		// A keyword after it is a change, and is then stable again.
		expect(await audit(withNotes(NOTE))).toBe(1);
		expect(await audit(withNotes(NOTE))).toBe(0);
	});

	// Kills: rows of another action, or of a call, counted as the newest record of the path.
	test("only config_value_coerced rows count as a record of the path", async () => {
		await deps.db.insert(auditEvents).values({
			actorType: "system",
			action: "config_loaded",
			data: { ...NOTE },
			at: deps.clock.now(),
		});
		expect(await audit(withNotes(NOTE))).toBe(1);
		expect(await rows()).toEqual([NOTE]);
	});

	// Kills: the check made outside the transaction that writes (two starts both read "no row" and
	// both write). On PGlite, one connection, a check inside the writing transaction gives one row.
	// On PostgreSQL two transactions can still both read "no row" under read committed; the lock
	// that makes it one row there is pinned in tests/postgres/w3_coercion_race.pgtest.ts.
	test("two starts at once write one row between them", async () => {
		const written = await Promise.all([
			audit(parseBusinessConfig(OLD_FILE)),
			audit(parseBusinessConfig(OLD_FILE)),
		]);
		expect(written.reduce((sum, n) => sum + n, 0)).toBe(1);
		expect(await rows()).toEqual([NOTE]);
	});

	// Kills: "all of them or none" lost with the new rule: a refused note still stops everything,
	// also when another note of the list was already recorded.
	test("a refused note still stops the start when another note is already on record", async () => {
		await audit(withNotes(NOTE));
		await expect(
			audit(withNotes(OTHER, { ...NOTE, to: "4165550199" })),
		).rejects.toBeInstanceOf(CoercionNoteRefused);
		expect(await rows()).toEqual([NOTE]);
	});
});
