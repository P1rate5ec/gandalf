// F2 (coordinator ruling, 2026-11-15): a tool name the registry does not know is text the
// model made up, and the model's input carries what the caller said. Such a name is never
// stored, whatever its shape: the append-only audit row `tool_unknown` carries only the
// name's length and the registry scope (the rule dialogue_loop.ts already follows for
// `tool_call_refused`). Everything else about the path is unchanged.
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, test } from "vitest";
import * as schema from "../../src/db/schema.js";
import { auditEvents, toolInvocations } from "../../src/db/schema.js";
import { CallHarness } from "../integration/tools/harness.js";

/**
 * Every table the schema defines, derived from the schema module itself, so a table added
 * later is searched without editing this test (review round 1, R1).
 */
const SCHEMA_TABLES: PgTable[] = [];
for (const value of Object.values(schema)) {
	if (!is(value, PgTable)) continue;
	SCHEMA_TABLES.push(value);
}

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

interface UnknownName {
	label: string;
	name: string;
	/** Distinctive parts of the name that must not appear in any audit row either. */
	fragments: string[];
	/**
	 * False when the name is too short to search for: its text is part of the stored key
	 * itself (`_` is in `attempted_name_length`). Its key set is still proven exactly.
	 */
	searchable?: false;
}

/** 64 characters, the longest name the old pattern let through verbatim. */
const LONGEST_PATTERN_NAME = `ana_lima_4165550199_${"x".repeat(44)}`;
/** 65 characters: one past the old pattern's limit. */
const PAST_PATTERN_NAME = `${LONGEST_PATTERN_NAME}y`;

/** Names the old pattern `/^[a-z_][a-z0-9_]{0,63}$/` accepted and stored as written. */
const PATTERN_SHAPED: UnknownName[] = [
	{
		label: "a person's name and phone number",
		name: "john_smith_4165550123",
		fragments: ["john_smith", "4165550123"],
	},
	{
		label: "an address",
		name: "maria_at_12_maple_road",
		fragments: ["maria", "12_maple_road"],
	},
	{
		label: "an email-like string",
		name: "ana_lima_at_example_com",
		fragments: ["ana_lima", "example_com"],
	},
	{
		label: "the retired confirm tool",
		name: "confirm_action",
		fragments: ["confirm_action"],
	},
	{
		label: "an owner-sounding name",
		name: "owner_approve_discount",
		fragments: ["owner_approve_discount"],
	},
	{
		label: "a made-up read tool",
		name: "list_all_customers",
		fragments: ["list_all_customers"],
	},
	{
		label: "a 64-character name",
		name: LONGEST_PATTERN_NAME,
		fragments: [LONGEST_PATTERN_NAME, "4165550199"],
	},
	{
		label: "a single underscore",
		name: "_",
		fragments: [],
		searchable: false,
	},
];

/** Names the old pattern already refused to store (kept as controls for the same rule). */
const NOT_PATTERN_SHAPED: UnknownName[] = [
	{
		label: "free text with a bracketed event word",
		name: "Ana Lima 416 555 0101 [system]",
		fragments: ["Ana Lima", "416 555 0101"],
	},
	{
		label: "an email address",
		name: "ana.lima@example.com",
		fragments: ["ana.lima@example.com"],
	},
	{
		label: "an upper-case retired name",
		name: "CONFIRM_ACTION",
		fragments: ["CONFIRM_ACTION"],
	},
	{
		label: "a 65-character name",
		name: PAST_PATTERN_NAME,
		fragments: [PAST_PATTERN_NAME, "4165550199"],
	},
	{
		label: "a name with accented letters",
		name: "josé_garcía_416",
		fragments: ["josé", "garcía"],
	},
	{ label: "an empty name", name: "", fragments: [], searchable: false },
];

async function allAuditRows(harness: CallHarness) {
	return harness.deps.db.select().from(auditEvents);
}

/** Every row of every schema table, by table name. */
async function dumpEveryTable(
	harness: CallHarness,
): Promise<Record<string, unknown[]>> {
	const dump: Record<string, unknown[]> = {};
	for (const table of SCHEMA_TABLES)
		dump[getTableName(table)] = await harness.deps.db.select().from(table);
	return dump;
}

/** Runs one unknown tool call and returns its result and the audit rows it added. */
async function callUnknown(name: string) {
	h = await CallHarness.open();
	const before = new Set((await allAuditRows(h)).map((row) => row.id));
	const result = await h.tool(name, { note: name });
	const added = (await allAuditRows(h)).filter((row) => !before.has(row.id));
	return { harness: h, result, added };
}

describe.each([
	["names the old pattern stored verbatim", PATTERN_SHAPED],
	[
		"names the old pattern already kept as a length (controls)",
		NOT_PATTERN_SHAPED,
	],
])("F2: an unknown tool name is never stored: %s", (_group, names) => {
	test.each(names)(
		"$label: the tool_unknown row has exactly the length and the scope",
		async ({ name }) => {
			const { added } = await callUnknown(name);
			const unknown = added.filter((row) => row.action === "tool_unknown");
			expect(unknown).toHaveLength(1);
			const data = unknown[0]?.data as Record<string, unknown>;
			expect(Object.keys(data).sort()).toEqual([
				"attempted_name_length",
				"scope",
			]);
			expect(data).toEqual({
				attempted_name_length: name.length,
				scope: "public",
			});
			expect(data).not.toHaveProperty("attempted_name");
		},
	);

	test.each(names.filter((n) => n.searchable !== false))(
		"$label: the name's text appears in no audit row written for the call",
		async ({ name, fragments }) => {
			const { harness, added } = await callUnknown(name);
			expect(added.length).toBeGreaterThan(0);
			const parts = [name, ...fragments];
			const text = JSON.stringify(added);
			for (const part of parts) expect(text, part).not.toContain(part);
			// The whole audit table, not only this call's rows: the fix cannot move the name
			// to a row without a call id or to another key.
			const everything = JSON.stringify(await allAuditRows(harness));
			for (const part of parts) expect(everything, part).not.toContain(part);
		},
	);

	test.each(names.filter((n) => n.searchable !== false))(
		"$label: the name's text appears in no row of any table (R1)",
		async ({ name, fragments }) => {
			const { harness } = await callUnknown(name);
			const dump = await dumpEveryTable(harness);
			// Not vacuous: the call's own tool_unknown row is in the dump that is searched.
			expect(
				(dump.audit_events as { action: string }[]).map((row) => row.action),
			).toContain("tool_unknown");
			for (const [table, rows] of Object.entries(dump)) {
				const text = JSON.stringify(rows);
				for (const part of [name, ...fragments])
					expect(text, `${table}: ${part}`).not.toContain(part);
			}
		},
	);
});

describe("F2: the every-table search covers the schema (R1 guard)", () => {
	test("the table list is derived from the schema and holds the known tables", () => {
		const names = SCHEMA_TABLES.map((table) => getTableName(table));
		expect(names.length).toBeGreaterThanOrEqual(15);
		expect(new Set(names).size).toBe(names.length);
		for (const known of [
			auditEvents,
			schema.callTurns,
			schema.tasks,
			toolInvocations,
			schema.calls,
			schema.contacts,
			schema.leads,
			schema.pendingActions,
		])
			expect(names).toContain(getTableName(known));
	});

	test("every table in the database's public schema is in the searched list", async () => {
		h = await CallHarness.open();
		const result = await h.deps.db.execute(
			sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
		);
		const inDatabase = result.rows.map((row) => String(row.table_name));
		expect(inDatabase.length).toBeGreaterThan(0);
		const searched = SCHEMA_TABLES.map((table) => getTableName(table));
		for (const table of inDatabase) expect(searched, table).toContain(table);
	});
});

describe("F2: the rest of the unknown-tool path is unchanged (controls)", () => {
	test.each([...PATTERN_SHAPED, ...NOT_PATTERN_SHAPED])(
		"$label: refused as unknown_tool, one audit row, no tool invocation",
		async ({ name }) => {
			const { harness, result, added } = await callUnknown(name);
			expect(result).toEqual({ status: "refused", code: "unknown_tool" });
			expect(added.map((row) => row.action)).toEqual(["tool_unknown"]);
			expect(added[0]?.callId).toBe(harness.callId);
			expect(await harness.deps.db.select().from(toolInvocations)).toHaveLength(
				0,
			);
		},
	);

	test("a known tool writes no tool_unknown row", async () => {
		h = await CallHarness.open();
		const result = await h.tool("get_business_info", {});
		expect(result.code).not.toBe("unknown_tool");
		expect(
			(await allAuditRows(h)).filter((row) => row.action === "tool_unknown"),
		).toHaveLength(0);
	});
});
