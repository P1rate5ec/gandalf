import { describe, expect, test } from "vitest";
import {
	APPEND_ONLY_TABLES,
	NO_ACCESS_TABLES,
	noAccessTables,
	OFFICE_DELETE_TABLES,
	PUBLIC_NO_ACCESS_TABLES,
	PUBLIC_WRITE_TABLES,
	runtimeRoleStatements,
	WORKER_WRITE_TABLES,
} from "../../../src/db/runtime_role.js";
import { declaredTables } from "../../../src/services/preflight/grant_reads.js";
import { importersOf, writersOf } from "../../support/table_writers.js";

// The seven statements are copy fixed by the plan (Task 6, "Grants"). An exact array
// match means a statement that grants more (DELETE, TRUNCATE, TRIGGER, UPDATE on an
// append-only table) or drops one fails this test.
const EXPECTED = [
	"REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
	'GRANT USAGE ON SCHEMA public TO "nick_runtime";',
	'GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO "nick_runtime";',
	// Amendment 2 (B2): schema-qualified, so a decoy schema first on the owner's
	// search_path cannot take the revoke.
	'REVOKE UPDATE ON TABLE public."audit_events", public."negotiation_events" FROM "nick_runtime";',
	'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "nick_runtime";',
	'ALTER DEFAULT PRIVILEGES FOR ROLE "nick_owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO "nick_runtime";',
	'ALTER DEFAULT PRIVILEGES FOR ROLE "nick_owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "nick_runtime";',
];
/** The eighth takes the owner's tables away; the tables are the code's own. */
const OWNER_REVOKE =
	/^REVOKE INSERT, UPDATE ON TABLE (public\."[a-z_]+"(, )?)+ FROM "nick_runtime";$/;
const ROLES = { runtime_role: "nick_runtime", owner_role: "nick_owner" };
/** The ninth: nothing at all on the owner's phones and pairing codes. */
const NO_ACCESS_REVOKE =
	'REVOKE ALL ON TABLE public."owner_agent_phone_devices", public."owner_agent_phone_idempotency", public."owner_agent_phone_pairing_codes", public."owner_agent_phone_push_items", public."owner_agent_phone_push_messages", public."owner_agent_phone_push_tokens" FROM "nick_runtime";';
/** The public kind's ninth (review F-2, D-161): the phone tables and the owner's records. */
const PUBLIC_NO_ACCESS_REVOKE =
	'REVOKE ALL ON TABLE public."business_review_replies", public."business_reviews", public."connection_drafts", public."connection_invoices", public."connection_seen", public."owner_agent_phone_devices", public."owner_agent_phone_idempotency", public."owner_agent_phone_pairing_codes", public."owner_agent_phone_push_items", public."owner_agent_phone_push_messages", public."owner_agent_phone_push_tokens", public."owner_job_checklist_items", public."owner_job_checklist_templates", public."owner_job_notes", public."owner_job_time_entries", public."owner_routine_runs", public."owner_routines", public."weekly_brief_settings", public."writing_style_observations", public."writing_style_settings" FROM "nick_runtime";';
/** The tenth (FL-227, D-162): DELETE on the office's seven tables (five until D-167), given to the office and taken from public. */
const OFFICE_DELETE_LIST =
	'public."business_review_replies", public."business_reviews", public."connection_busy", public."connection_drafts", public."connection_invoices", public."connection_seen", public."writing_style_observations"';
const OFFICE_DELETE_GRANT = `GRANT DELETE ON TABLE ${OFFICE_DELETE_LIST} TO "nick_runtime";`;
const PUBLIC_DELETE_REVOKE = `REVOKE DELETE ON TABLE ${OFFICE_DELETE_LIST} FROM "nick_runtime";`;
const revoked = (kind?: "public" | "office") =>
	[
		...(runtimeRoleStatements(ROLES, kind)[7] ?? "").matchAll(
			/public\."([a-z_]+)"/g,
		),
	].map((m) => String(m[1]));
const declared = () => declaredTables().map((table) => table.name);

/** The owner's yes to one waiting message. */
const RELEASE = "src/services/owner/outbound_approval.ts";

const BAD_NAMES = ["Nick", "a;drop", "", "a".repeat(64)];

describe("runtimeRoleStatements", () => {
	test("builds exactly the ten grant statements for nick_runtime and nick_owner", () => {
		const built = runtimeRoleStatements({
			runtime_role: "nick_runtime",
			owner_role: "nick_owner",
		});
		expect(built.slice(0, 7)).toEqual(EXPECTED);
		expect(built).toHaveLength(10);
		expect(built[7]).toMatch(OWNER_REVOKE);
		// The default kind is public.
		expect(built[8]).toBe(PUBLIC_NO_ACCESS_REVOKE);
		expect(built[9]).toBe(PUBLIC_DELETE_REVOKE);
		const office = runtimeRoleStatements(ROLES, "office");
		expect(office).toHaveLength(10);
		expect(office.slice(0, 7)).toEqual(EXPECTED);
		expect(office[8]).toBe(NO_ACCESS_REVOKE);
		expect(office[9]).toBe(OFFICE_DELETE_GRANT);
	});

	// FL-227 (D-162): the admin's Read now, Turn off, Disconnect and style page delete rows as the
	// office role; exactly these seven tables (D-162, D-167), by name, and never an audit, phone or agent table.
	test("the tenth gives the office DELETE on its seven tables only, and takes it from public", () => {
		expect([...OFFICE_DELETE_TABLES]).toEqual([
			// D-167: what Google reviews read is forgotten when the use goes off.
			"business_review_replies",
			"business_reviews",
			"connection_busy",
			"connection_drafts",
			"connection_invoices",
			"connection_seen",
			"writing_style_observations",
		]);
		for (const table of OFFICE_DELETE_TABLES) {
			expect(declared()).toContain(table);
			expect(APPEND_ONLY_TABLES as readonly string[]).not.toContain(table);
			expect(NO_ACCESS_TABLES).not.toContain(table);
			expect(table.startsWith("owner_agent_")).toBe(false);
			// The public processes never delete, so they never needed it.
			expect(PUBLIC_WRITE_TABLES as readonly string[]).not.toContain(table);
		}
		for (const kind of ["public", "office"] as const) {
			const built = runtimeRoleStatements(ROLES, kind);
			// Only the tenth names DELETE, and no statement grants TRUNCATE, TRIGGER or REFERENCES.
			for (const [i, statement] of built.entries()) {
				if (i !== 9) expect(statement, `${kind} ${i}`).not.toMatch(/DELETE/);
				expect(statement, `${kind} ${i}`).not.toMatch(
					/TRUNCATE|TRIGGER|REFERENCES|\bALL PRIVILEGES\b/,
				);
			}
			// No default privilege carries DELETE: a new table gets none.
			for (const statement of built.filter((s) =>
				s.startsWith("ALTER DEFAULT"),
			))
				expect(statement).not.toMatch(/DELETE/);
		}
	});

	// Review F-2 (2026-12-13, D-161): drafts, customer invoices, mailbox ids, routines and the
	// learned style are the owner's; the processes a stranger reaches read none of them.
	test("the public kind's ninth also takes the owner's records; the office keeps them; booking keeps the calendar", () => {
		expect([...PUBLIC_NO_ACCESS_TABLES].sort()).toEqual(
			[
				// D-167: Google reviews, replies waiting for the owner, the weekly brief's settings.
				"business_review_replies",
				"business_reviews",
				"connection_drafts",
				"connection_invoices",
				"connection_seen",
				// Lane jobsched (D-185, D-186).
				"owner_job_checklist_items",
				"owner_job_checklist_templates",
				// Lane field (D-168).
				"owner_job_notes",
				"owner_job_time_entries",
				"owner_routine_runs",
				"owner_routines",
				"writing_style_observations",
				"writing_style_settings",
				"weekly_brief_settings",
			].sort(),
		);
		// Every declared style table, a new one too.
		for (const name of declared().filter((n) => n.startsWith("writing_style_")))
			expect(PUBLIC_NO_ACCESS_TABLES).toContain(name);
		// Booking reads the calendar's busy times (src/services/booking.ts calendarBusy).
		for (const name of ["connections", "connection_busy"]) {
			expect(declared()).toContain(name);
			expect(noAccessTables("public")).not.toContain(name);
		}
		expect([...noAccessTables("public")].sort()).toEqual(
			[...NO_ACCESS_TABLES, ...PUBLIC_NO_ACCESS_TABLES].sort(),
		);
		expect(noAccessTables("office")).toEqual(NO_ACCESS_TABLES);
		for (const table of PUBLIC_NO_ACCESS_TABLES) {
			expect(PUBLIC_WRITE_TABLES as readonly string[]).not.toContain(table);
			expect(WORKER_WRITE_TABLES as readonly string[]).not.toContain(table);
		}
		const built = runtimeRoleStatements(ROLES, "public");
		expect(built[8]).toBe(PUBLIC_NO_ACCESS_REVOKE);
		// After it only the tenth, which takes DELETE away and grants nothing.
		expect(built.slice(9)).toEqual([PUBLIC_DELETE_REVOKE]);
	});

	// Review M1 (2026-12-13): a public process read pairing-code digests and broke them offline.
	test("the ninth takes every privilege on the phone tables from both kinds, and nothing after grants them back", () => {
		expect([...NO_ACCESS_TABLES].sort()).toEqual([
			"owner_agent_phone_devices",
			// Lane field (D-168): the safe actions' replay keys.
			"owner_agent_phone_idempotency",
			"owner_agent_phone_pairing_codes",
			// Lane pushvoice (D-158): the push tokens, messages and told things.
			"owner_agent_phone_push_items",
			"owner_agent_phone_push_messages",
			"owner_agent_phone_push_tokens",
		]);
		// Every declared phone table, a new one too.
		expect([...NO_ACCESS_TABLES].sort()).toEqual(
			declared()
				.filter((name) => name.startsWith("owner_agent_phone_"))
				.sort(),
		);
		for (const kind of ["public", "office"] as const) {
			const built = runtimeRoleStatements(ROLES, kind);
			const ninth = built[8] ?? "";
			for (const table of NO_ACCESS_TABLES)
				expect(ninth, `${kind} ${table}`).toContain(`public."${table}"`);
			expect(ninth, kind).toMatch(/^REVOKE ALL ON TABLE /);
			// Nothing after it grants them back: the tenth names none of this kind's tables, or
			// only revokes.
			for (const after of built.slice(9)) {
				if (after.startsWith("REVOKE ")) continue;
				for (const table of noAccessTables(kind))
					expect(after, `${kind} ${table}`).not.toContain(`public."${table}"`);
			}
		}
		expect(runtimeRoleStatements(ROLES, "office")[8]).toBe(NO_ACCESS_REVOKE);
		for (const table of NO_ACCESS_TABLES) {
			expect(PUBLIC_WRITE_TABLES as readonly string[]).not.toContain(table);
			expect(WORKER_WRITE_TABLES as readonly string[]).not.toContain(table);
		}
	});

	// L7 (review of 2026-11-24)
	// F-02: the third list is the one table whose rows, not whose name, say who may write.
	test("every table but those the public processes write is in the revoke, a new one too", () => {
		expect(
			[...revoked(), ...PUBLIC_WRITE_TABLES, ...WORKER_WRITE_TABLES].sort(),
		).toEqual(declared().sort());
		for (const table of [
			"outbound_approvals",
			"invoices",
			"payments",
			"stock_items",
			"follow_up_switches",
			"negotiation_policies",
			"job_photos",
			"fact_proposals",
			"owner_agent_approvals",
		])
			expect(revoked()).toContain(table);
	});

	test("the list is what the brain, the website and the carrier line really write", () => {
		const written = new Set(
			["brain_server", "site_server", "carrier_server"].flatMap((name) => [
				...writersOf(`src/cli/${name}.ts`),
			]),
		);
		expect([...written].sort()).toEqual([...PUBLIC_WRITE_TABLES].sort());
	});

	test("so do the commands that share their role", () => {
		for (const name of ["spool_replay", "calendar_link"])
			for (const table of writersOf(`src/cli/${name}.ts`))
				expect(PUBLIC_WRITE_TABLES, name).toContain(table);
		// What deliver writes when it sends: everything but the owner's release of a message.
		for (const table of writersOf("src/cli/deliver.ts", [RELEASE]))
			expect(
				[...PUBLIC_WRITE_TABLES, ...WORKER_WRITE_TABLES],
				"deliver",
			).toContain(table);
	});

	// Catches: the third list used as a way to open another table to the public role.
	test("the third list is the heartbeat table and nothing else", () => {
		expect([...WORKER_WRITE_TABLES]).toEqual(["process_heartbeats"]);
		expect(PUBLIC_WRITE_TABLES).not.toContain("process_heartbeats");
	});

	// Catches: a pivot for the row rule that the public role is ever given.
	test("the row rule's pivot is the owner's: the public role may never write the switches", () => {
		expect(revoked()).toContain("follow_up_switches");
		expect(revoked("office")).not.toContain("follow_up_switches");
		expect(revoked()).not.toContain("process_heartbeats");
		expect(revoked("office")).not.toContain("process_heartbeats");
	});

	// Catches: the brain, the site or the carrier line given the worker's word to write.
	test("deliver writes the heartbeat and the spool and calendar commands do not", () => {
		expect([...writersOf("src/cli/deliver.ts", [RELEASE])]).toContain(
			"process_heartbeats",
		);
		for (const name of ["spool_replay", "calendar_link"])
			expect([...writersOf(`src/cli/${name}.ts`)]).not.toContain(
				"process_heartbeats",
			);
	});

	// D-096: a release sends or issues the document with it, so it writes the office's tables.
	test("deliver reaches the owner's release only for --approve, which this role may not write", () => {
		expect(importersOf("src/cli/deliver.ts", RELEASE)).toEqual([
			"src/cli/deliver.ts",
		]);
		expect([...writersOf(RELEASE)]).toContain("outbound_approvals");
		expect(revoked()).toContain("outbound_approvals");
		for (const name of ["brain_server", "site_server", "carrier_server"])
			expect(importersOf(`src/cli/${name}.ts`, RELEASE), name).toEqual([]);
	});

	test("the office role loses the owner agent's tables only", () => {
		expect(revoked("office").sort()).toEqual(
			declared()
				.filter((name) => name.startsWith("owner_agent_"))
				.sort(),
		);
		expect(revoked("office").length).toBeGreaterThan(8);
	});

	test.each(BAD_NAMES)("throws for the runtime role name %j", (name) => {
		expect(() =>
			runtimeRoleStatements({ runtime_role: name, owner_role: "nick_owner" }),
		).toThrow();
	});

	test.each(BAD_NAMES)("throws for the owner role name %j", (name) => {
		expect(() =>
			runtimeRoleStatements({ runtime_role: "nick_runtime", owner_role: name }),
		).toThrow();
	});

	// Amendment 2 (B3): pg_ is reserved for predefined roles; ROLE_NAME itself is unchanged.
	test.each(["pg_runtime", "pg_read_server_files"])(
		"throws for the pg_-prefixed runtime role name %j",
		(name) => {
			expect(() =>
				runtimeRoleStatements({ runtime_role: name, owner_role: "nick_owner" }),
			).toThrow();
		},
	);

	test.each(["pg_owner", "pg_database_owner"])(
		"throws for the pg_-prefixed owner role name %j",
		(name) => {
			expect(() =>
				runtimeRoleStatements({
					runtime_role: "nick_runtime",
					owner_role: name,
				}),
			).toThrow();
		},
	);

	test("throws when the runtime and owner roles are the same", () => {
		expect(() =>
			runtimeRoleStatements({
				runtime_role: "nick_runtime",
				owner_role: "nick_runtime",
			}),
		).toThrow();
	});
});
