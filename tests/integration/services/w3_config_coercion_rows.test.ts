import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type BusinessConfig,
	type CoercionNote,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { auditEvents } from "../../../src/db/schema.js";
import {
	auditConfigCoercions,
	CoercionNoteRefused,
} from "../../../src/services/config_audit.js";
import { auditRows, createTestDeps, START, type TestDeps } from "./support.js";

/*
 * Wave 3, task 2a: the rows the start-up audit writes for coerced configuration values, and what
 * a note may put in them (review T2A-4, T2A-5). No value is coerced by this task, so a
 * configuration that carries a note is built here by hand. The start itself is in
 * w3_config_coercion_audit.test.ts.
 */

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
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
});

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

	test("all of them or none: a second row that cannot be written leaves no first row (T2A-5)", async () => {
		// The database refuses the second insert into audit_events, once.
		await deps.db.execute(sql.raw("create sequence w3_2a_second_insert"));
		await deps.db.execute(
			sql.raw(`create function w3_2a_fail_second() returns trigger as $$
begin
	if nextval('w3_2a_second_insert') = 2 then
		raise exception 'w3 2a injected failure';
	end if;
	return new;
end
$$ language plpgsql`),
		);
		await deps.db.execute(
			sql.raw(`create trigger w3_2a_fail_second before insert on audit_events
for each row execute function w3_2a_fail_second()`),
		);
		const config = withNotes({}, NOTE_A, NOTE_B);
		await expect(auditConfigCoercions({ ...deps, config })).rejects.toThrow();
		expect(await allAuditRows()).toHaveLength(0);
	});
});

describe("W3 2a T2A-4: what a note may put in the audit trail", () => {
	// Secret-looking values are joined at run time, so no literal here looks like a credential
	// to the repository's secrets scan. None is a credential.
	const HOSTILE = [
		["sk", "live", "4f9a8b7c6d5e4f3a2b1c"].join("_"),
		["sk", "ant", "api03", `${"AbCdEf".repeat(3)}0123`].join("-"),
		"4165550199",
		"+1 416 555 0199",
		"call 555 0100",
		"x".repeat(10_000),
		"true\nfalse",
		"\u0000\u001b[2Jtrue",
		"",
		" true",
		"TRUE",
	];

	test("a raw value that is not one of the loader's keywords is recorded as the word unreadable, never as typed", async () => {
		for (const from of HOSTILE) {
			const config = withNotes({}, { ...NOTE_A, from });
			expect(await auditConfigCoercions({ ...deps, config })).toBe(1);
		}
		const rows = await auditRows(deps.db, ACTION);
		expect(rows).toHaveLength(HOSTILE.length);
		for (const row of rows)
			expect(row.data).toEqual({ ...NOTE_A, from: "unreadable" });
		const stored = JSON.stringify(rows.map((row) => row.data));
		for (const value of HOSTILE.filter((v) => v.trim().length > 3))
			expect(stored).not.toContain(value);
	});

	test("a raw value that is not a string at all is recorded as unreadable", async () => {
		for (const from of [undefined, null, 4165550199, { secret: "x" }, ["x"]]) {
			const config = withNotes({}, {
				...NOTE_A,
				from,
			} as unknown as CoercionNote);
			await auditConfigCoercions({ ...deps, config });
		}
		const rows = await auditRows(deps.db, ACTION);
		expect(rows.map((row) => (row.data as CoercionNote).from)).toEqual(
			Array.from({ length: 5 }, () => "unreadable"),
		);
	});

	test("a note whose `to` is not a keyword stops the start, and no row of any note is written", async () => {
		for (const to of [...HOSTILE, undefined as unknown as string]) {
			const config = withNotes({}, NOTE_B, { ...NOTE_A, to });
			const refused = await auditConfigCoercions({ ...deps, config }).then(
				() => undefined,
				(error: unknown) => error,
			);
			expect(refused).toBeInstanceOf(CoercionNoteRefused);
			// The refusal names which note and which field, and nothing of the note itself.
			expect((refused as Error).message).toBe(
				"auditConfigCoercions: note 1 has a `to` that is not a keyword of the loader",
			);
		}
		expect(await allAuditRows()).toHaveLength(0);
	});

	test("a note whose `path` is not a setting's dotted path stops the start, and no row is written", async () => {
		for (const path of [
			"Scheduling.enabled",
			"scheduling enabled",
			"scheduling.enabled = 4165550199",
			"scheduling..enabled",
			".scheduling",
			"scheduling.",
			`scheduling.${"x".repeat(200)}`,
			"a\nb",
			"",
			undefined as unknown as string,
		]) {
			const config = withNotes({}, { ...NOTE_A, path });
			const refused = await auditConfigCoercions({ ...deps, config }).then(
				() => undefined,
				(error: unknown) => error,
			);
			expect(refused).toBeInstanceOf(CoercionNoteRefused);
			expect((refused as Error).message).toBe(
				"auditConfigCoercions: note 0 has a `path` that is not a setting's dotted path",
			);
		}
		expect(await allAuditRows()).toHaveLength(0);
	});
});
