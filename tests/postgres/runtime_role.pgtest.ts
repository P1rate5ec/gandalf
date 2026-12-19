import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import type { Database } from "../../src/db/client.js";
import {
	APPEND_ONLY_TABLES,
	applyRuntimeGrants,
	checkRuntimeRole,
	NO_ACCESS_TABLES,
	noAccessTables,
	OWNER_ONLY_TABLES,
	PUBLIC_NO_ACCESS_TABLES,
	PUBLIC_WRITE_TABLES,
	runtimeRoleStatements,
} from "../../src/db/runtime_role.js";
import { bookAppointment } from "../../src/services/booking.js";
import { startCall } from "../../src/services/calls.js";
import { saveConfirmedCallerDetails } from "../../src/services/contacts.js";
import { recordInboundMessage } from "../../src/services/follow_ups/inbound_messages.js";
import { purgeExpiredPersonalData } from "../../src/services/retention_age.js";
import { fileEstimate } from "../../src/services/website/estimates.js";
import { SCHEDULING_CONFIG, START } from "../integration/services/support.js";
import { MemoryPhotos } from "../support/memory_photos.js";
import {
	createScratchPg,
	pgServiceDeps,
	type ScratchPg,
	sqlState,
} from "./support.js";

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

type Conn = { db: Database; close(): Promise<void> };
type Roles = { runtime_role: string; owner_role: string };

let scratch: ScratchPg;
let roles: Roles;
/** The scratch suffix: the database is w1_<hex>. */
let hex: string;
/** As the runtime role (connect("runtime")). */
let runtime: Conn;
/** As the owner role (connect("owner")). */
let owner: Conn;

/** A query as the admin login on the scratch database. */
const q = (statement: string, params: unknown[]) =>
	scratch.admin(statement, params);

/** The ten statements, run by the owner on one session. */
async function applyStatementsAsOwner(): Promise<void> {
	const c = await scratch.client("owner");
	try {
		for (const statement of runtimeRoleStatements(roles)) {
			await c.query(statement);
		}
	} finally {
		await c.end();
	}
}

/**
 * Drops a NOLOGIN role a test created, with what it holds here. Idempotent: a no-op
 * when the role is already gone, so a test's own cleanup and the afterAll backstop
 * can both call it. REVOKE of a membership or privilege that was never granted is
 * only a warning in PostgreSQL.
 */
async function dropTestRole(name: string): Promise<void> {
	const found = await scratch.admin(
		"select 1 from pg_roles where rolname = $1",
		[name],
	);
	if (found.length === 0) return;
	await scratch.admin(`REVOKE ${name} FROM ${roles.runtime_role}`);
	await scratch.admin(`REVOKE CREATE ON SCHEMA public FROM ${name}`);
	await scratch.admin(`DROP ROLE ${name}`);
}

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	roles = {
		runtime_role: scratch.runtime_role,
		owner_role: scratch.owner_role,
	};
	hex = scratch.database.slice("w1_".length);
	await applyStatementsAsOwner();
	runtime = scratch.connect("runtime");
	owner = scratch.connect("owner");
	// Seed rows, as the runtime role (the product is the owner's to add): without a row the owner's UPDATE never reaches
	// the row trigger. The product comes first for negotiation_events.product_id.
	const product = await owner.db.execute(
		sql`insert into products (sku, name) values ('w1-seed', 'Seed product') returning id`,
	);
	const productId = String(product.rows[0]?.id);
	await runtime.db.execute(
		sql`insert into audit_events (actor_type, action) values ('system', 'w1_seed')`,
	);
	await runtime.db.execute(
		sql`insert into negotiation_events (product_id, quantity, offered_unit_price_cents, decision, result) values (${productId}::uuid, 2, 1000, 'disabled', '{}'::jsonb)`,
	);
});

afterAll(async () => {
	if (scratch === undefined) return;
	try {
		// Backstop only: each test drops its own roles. Roles are cluster-wide, so a
		// leftover would outlive the scratch database.
		if (hex !== undefined) {
			for (const name of [`w1_priv_${hex}`, `w1_extra_${hex}`]) {
				await dropTestRole(name).catch(() => undefined);
			}
		}
	} finally {
		await scratch.drop();
	}
});

/** UPDATE, DELETE, TRUNCATE, DISABLE TRIGGER and DROP TRIGGER, as runtime: each 42501. */
async function expectAuditTrailRefusals(): Promise<void> {
	const update = {
		audit_events: "UPDATE audit_events SET action = 'x'",
		negotiation_events: "UPDATE negotiation_events SET quantity = 1",
	};
	for (const table of ["audit_events", "negotiation_events"] as const) {
		for (const stmt of [
			update[table],
			`DELETE FROM ${table}`,
			`TRUNCATE ${table}`,
			`ALTER TABLE ${table} DISABLE TRIGGER ALL`,
			`DROP TRIGGER ${table}_append_only ON ${table}`,
		]) {
			expect(await sqlState(runtime, stmt), stmt).toBe("42501");
		}
	}
}

test("the runtime role inserts and reads the audit trail", async () => {
	expect(
		await sqlState(
			runtime,
			"INSERT INTO audit_events (actor_type, action) VALUES ('system', 'w1_probe')",
		),
	).toBe("ok");
	const result = await runtime.db.execute(
		sql`select count(*)::int as n from audit_events where action = 'w1_probe'`,
	);
	expect(result.rows[0]?.n).toBe(1);
});

test("the runtime role cannot change the audit trail", async () => {
	await expectAuditTrailRefusals();
});

test("control: as the owner the trigger itself refuses an update", async () => {
	// restrict_violation, raised by reject_append_only_change():
	// src/db/migrations/0001_constraints_and_triggers.sql:18-20
	expect(await sqlState(owner, "UPDATE audit_events SET action = 'x'")).toBe(
		"23001",
	);
	expect(
		await sqlState(owner, "UPDATE negotiation_events SET quantity = 1"),
	).toBe("23001");
});

test("the runtime role cannot create tables", async () => {
	try {
		expect(await sqlState(runtime, "CREATE TABLE w1_x (id int)")).toBe("42501");
	} finally {
		// Were it created, the runtime role would own a table in every later check.
		await scratch.admin("DROP TABLE IF EXISTS w1_x");
	}
});

test("the application path works as the runtime role", async () => {
	const deps = pgServiceDeps(runtime.db, SCHEDULING_CONFIG);
	const { call } = await startCall(deps, {
		provider: "sim",
		provider_call_id: "w1-runtime-path",
		from_e164: "+14165550101",
		to_e164: null,
		is_simulated: true,
	});
	const saved = await saveConfirmedCallerDetails(deps, call.id, {
		full_name: "Ana",
		phone_e164: "+14165550101",
	});
	const booked = await bookAppointment(deps, {
		call_id: call.id,
		contact_id: saved.contact_id,
		starts_at: new Date("2030-01-08T15:00:00.000Z"),
		purpose: "estimate",
	});
	expect(booked.ok).toBe(true);
	// L7 (review of 2026-11-24): blanking goes through the owner's tables too, so it is his.
	const cutoff = new Date(START.getTime() + 800 * 86_400_000);
	await expect(purgeExpiredPersonalData(deps, cutoff)).rejects.toThrow();
	await expect(
		purgeExpiredPersonalData(
			pgServiceDeps(owner.db, SCHEDULING_CONFIG),
			cutoff,
		),
	).resolves.toBeDefined();
});

test("the server refuses the runtime role every write on every owner-only table", async () => {
	expect(OWNER_ONLY_TABLES.length).toBeGreaterThan(50);
	for (const table of OWNER_ONLY_TABLES) {
		const [column] = await scratch.admin(
			"select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1 and is_identity = 'NO' order by ordinal_position limit 1",
			[table],
		);
		const name = `"${String(column?.name)}"`;
		expect(
			await sqlState(runtime, `INSERT INTO "${table}" DEFAULT VALUES`),
			table,
		).toBe("42501");
		expect(
			await sqlState(runtime, `UPDATE "${table}" SET ${name} = ${name}`),
			table,
		).toBe("42501");
		expect(
			await sqlState(runtime, `SELECT 1 FROM "${table}" LIMIT 1`),
			table,
		).toBe(noAccessTables("public").includes(table) ? "42501" : "ok");
	}
});

// Review M1 (2026-12-13): no pairing-code or device-token digest is readable by the public role.
test("the server refuses the runtime role any read of the phone tables", async () => {
	// Two phone tables (0019), three push tables (0024, D-158) and the replay keys (0029, D-168).
	expect(NO_ACCESS_TABLES.length).toBe(6);
	for (const read of [
		"SELECT code_sha256 FROM owner_agent_phone_pairing_codes",
		"SELECT token_sha256 FROM owner_agent_phone_devices",
		"SELECT count(*) FROM owner_agent_phone_devices",
	])
		expect(await sqlState(runtime, read), read).toBe("42501");
	expect(
		await sqlState(owner, "SELECT count(*) FROM owner_agent_phone_devices"),
	).toBe("ok");
	// pg_read_all_data is not on the privileged list, but it reads every table: the checker says so.
	try {
		await scratch.admin(`GRANT pg_read_all_data TO ${roles.runtime_role}`);
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"reads_phone_secrets",
			"reads_owner_records",
		]);
	} finally {
		await scratch.admin(`REVOKE pg_read_all_data FROM ${roles.runtime_role}`);
	}
	expect(await checkRuntimeRole(q, roles)).toEqual([]);
});

// Review F-2 (2026-12-13, D-161): the owner's drafts, invoices, routines and style are not the
// public role's to read; booking's calendar tables are.
test("the server refuses the runtime role any read of the owner's records, not of booking's calendar", async () => {
	expect(PUBLIC_NO_ACCESS_TABLES.length).toBe(14); // seven, three of D-167, the job notes (D-168), a job's checklist, its templates and time entries (D-185, D-186)
	for (const table of PUBLIC_NO_ACCESS_TABLES)
		expect(
			await sqlState(runtime, `SELECT count(*) FROM "${table}"`),
			table,
		).toBe("42501");
	for (const table of ["connections", "connection_busy"])
		expect(
			await sqlState(runtime, `SELECT count(*) FROM "${table}"`),
			table,
		).toBe("ok");
	expect(await checkRuntimeRole(q, roles)).toEqual([]);
});

test("the server lets it update every table the public processes write", async () => {
	for (const table of PUBLIC_WRITE_TABLES) {
		if ((APPEND_ONLY_TABLES as readonly string[]).includes(table)) continue;
		const [column] = await scratch.admin(
			"select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position limit 1",
			[table],
		);
		const name = `"${String(column?.name)}"`;
		expect(
			await sqlState(
				runtime,
				`UPDATE "${table}" SET ${name} = ${name} WHERE false`,
			),
			table,
		).toBe("ok");
	}
});

test("the website's and the carrier line's writes work as the runtime role", async () => {
	const deps = {
		...pgServiceDeps(runtime.db, SCHEDULING_CONFIG),
		ids: new RandomIdGenerator(),
	};
	const filed = await fileEstimate(
		deps,
		{
			photos: new MemoryPhotos(),
			lexicon: { phrases: ["gas leak"], exclusions: [] },
		},
		{
			submission_key: "l7",
			full_name: "Bo",
			email: "bo@example.test",
			reply_by: "email",
			job_type: "A deck",
			photos: [],
		},
	);
	expect(filed).toMatchObject({ urgent: false });
	expect(
		await recordInboundMessage(deps, {
			channel: "sms",
			provider: "twilio",
			provider_message_id: "SM-l7",
			from: "+14165550102",
			body: "STOP",
		}),
	).toBeDefined();
});

test("a safe runtime role has no problems", async () => {
	expect(await checkRuntimeRole(q, roles)).toEqual([]);
});

test("refuses a privileged or owner-member runtime role", async () => {
	try {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} CREATEROLE`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["createrole"]);
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOCREATEROLE`);
		await scratch.admin(`GRANT ${roles.owner_role} TO ${roles.runtime_role}`);
		// Amendment 2 (B1), item by item. Member roles: runtime, owner, and pg_database_owner
		// (the owner owns the database). member_of_owner: direct membership.
		// create_on_public: pg_database_owner owns public (UC). create_on_database: the
		// owner owns the database, whose default ACL gives its owner CREATE.
		// owns_database_or_schema: member of public's owner. excess_table_privileges: the
		// owner owns every migrated table, so it holds DELETE, TRUNCATE, TRIGGER, REFERENCES.
		// Not owns_objects: the owner role is excluded, pg_database_owner is pinned (no
		// pg_shdepend rows), and the database's own owner row has dbid 0. Not
		// unsafe_default_privileges: the owner's public entry grants only SELECT, INSERT,
		// UPDATE and USAGE, SELECT (statements 6 and 7). reads_phone_secrets: the owner owns
		// the phone tables too (review M1, 2026-12-13), and reads_owner_records the owner's records
		// (review F-2, D-161), and deletes_office_records its DELETE on the office's five tables (D-162).
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"member_of_owner",
			"create_on_public",
			"create_on_database",
			"owns_database_or_schema",
			"excess_table_privileges",
			"reads_phone_secrets",
			"reads_owner_records",
			"deletes_office_records",
		]);
		await scratch.admin(
			`REVOKE ${roles.owner_role} FROM ${roles.runtime_role}`,
		);
	} finally {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOCREATEROLE`);
		await scratch.admin(
			`REVOKE ${roles.owner_role} FROM ${roles.runtime_role}`,
		);
	}
});

test("refuses a runtime role that can create in public or owns the database", async () => {
	try {
		await scratch.admin(
			`GRANT CREATE ON SCHEMA public TO ${roles.runtime_role}`,
		);
		expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public"]);
		await scratch.admin(
			`REVOKE CREATE ON SCHEMA public FROM ${roles.runtime_role}`,
		);
		await scratch.admin(
			`ALTER DATABASE ${scratch.database} OWNER TO ${roles.runtime_role}`,
		);
		// Amendment 2 (B1), item by item. Member roles: runtime and pg_database_owner.
		// create_on_public: pg_database_owner owns public (UC). create_on_database: the
		// database's default ACL gives its new owner CREATE. owns_database_or_schema:
		// datdba is the runtime role. Not owns_objects: database ownership is a pg_shdepend
		// row with dbid 0 (a shared object), not one of the current database. Not
		// excess_table_privileges: neither member role owns or holds a table privilege.
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"create_on_public",
			"create_on_database",
			"owns_database_or_schema",
		]);
		await scratch.admin(
			`ALTER DATABASE ${scratch.database} OWNER TO ${roles.owner_role}`,
		);
	} finally {
		await scratch.admin(
			`REVOKE CREATE ON SCHEMA public FROM ${roles.runtime_role}`,
		);
		await scratch.admin(
			`ALTER DATABASE ${scratch.database} OWNER TO ${roles.owner_role}`,
		);
	}
});

test("refuses a runtime role that is a member of a privileged role", async () => {
	const priv = `w1_priv_${hex}`; // created and dropped by this test (NOLOGIN)
	try {
		await scratch.admin(`CREATE ROLE ${priv} NOLOGIN CREATEROLE`);
		await scratch.admin(`GRANT ${priv} TO ${roles.runtime_role}`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["member_of_privileged"]);
		await scratch.admin(`REVOKE ${priv} FROM ${roles.runtime_role}`);
		await scratch.admin(`DROP ROLE ${priv}`);
		await scratch.admin(`GRANT pg_read_server_files TO ${roles.runtime_role}`);
		expect(await checkRuntimeRole(q, roles)).toEqual(["member_of_privileged"]);
		await scratch.admin(
			`REVOKE pg_read_server_files FROM ${roles.runtime_role}`,
		);
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	} finally {
		await dropTestRole(priv);
		await scratch.admin(
			`REVOKE pg_read_server_files FROM ${roles.runtime_role}`,
		);
	}
});

// Amendment A2. A superuser passes every privilege check, so only the first problem and a
// non-empty list are pinned.
test("refuses a superuser runtime role", async () => {
	try {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} SUPERUSER`);
		const problems = await checkRuntimeRole(q, roles);
		expect(problems.length).toBeGreaterThan(0);
		expect(problems[0]).toBe("superuser");
	} finally {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOSUPERUSER`);
	}
});

test.each([
	["CREATEDB", "NOCREATEDB", "createdb"],
	["BYPASSRLS", "NOBYPASSRLS", "bypassrls"],
] as const)("refuses a %s runtime role", async (on, off, problem) => {
	try {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} ${on}`);
		expect(await checkRuntimeRole(q, roles)).toEqual([problem]);
	} finally {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} ${off}`);
	}
});

test("refuses a runtime role that owns a table in public", async () => {
	const table = `w1_owned_${hex}`;
	try {
		await scratch.admin(`CREATE TABLE ${table} (id int)`);
		await scratch.admin(`ALTER TABLE ${table} OWNER TO ${roles.runtime_role}`);
		// Amendment 2 (B1, B7 L): also owns_objects (a member role owns an object of this
		// database), and excess_table_privileges (a table's owner holds DELETE, TRUNCATE,
		// TRIGGER and REFERENCES on its own ordinary table in public).
		expect(await checkRuntimeRole(q, roles)).toEqual([
			"owns_tables",
			"owns_objects",
			"excess_table_privileges",
		]);
	} finally {
		await scratch.admin(`DROP TABLE IF EXISTS ${table}`);
	}
});

test("reports a runtime role that does not exist as not_found", async () => {
	expect(
		await checkRuntimeRole(q, {
			runtime_role: `w1_absent_${hex}`,
			owner_role: roles.owner_role,
		}),
	).toEqual(["not_found"]);
});

test("the grant command fixes CREATE granted to PUBLIC on public", async () => {
	try {
		await scratch.admin("GRANT CREATE ON SCHEMA public TO PUBLIC");
		expect(await checkRuntimeRole(q, roles)).toEqual(["create_on_public"]);
		const c = await scratch.client("owner");
		try {
			expect(await applyRuntimeGrants(c, roles)).toEqual({
				ok: true,
				statements: 10,
			});
		} finally {
			await c.end();
		}
		expect(await checkRuntimeRole(q, roles)).toEqual([]);
	} finally {
		await scratch.admin("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
	}
});

test("the grant command refuses before applying, and rolls back a problem left after applying", async () => {
	const extra = `w1_extra_${hex}`; // created and dropped by this test (NOLOGIN)
	const c = await scratch.client("owner");
	try {
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} CREATEROLE`);
		expect(await applyRuntimeGrants(c, roles)).toEqual({
			ok: false,
			stage: "before",
			problems: ["createrole"],
		});
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOCREATEROLE`);
		// A role holding CREATE on public directly; statement 1 revokes only PUBLIC's grant, so the problem survives.
		await scratch.admin(`CREATE ROLE ${extra} NOLOGIN`);
		await scratch.admin(`GRANT CREATE ON SCHEMA public TO ${extra}`);
		await scratch.admin(`GRANT ${extra} TO ${roles.runtime_role}`);
		await scratch.admin(
			`REVOKE INSERT ON audit_events FROM ${roles.runtime_role}`,
		); // marker for the rollback
		expect(await applyRuntimeGrants(c, roles)).toEqual({
			ok: false,
			stage: "after",
			problems: ["create_on_public"],
		});
		expect(
			(
				await scratch.admin(
					`select has_table_privilege('${roles.runtime_role}', 'audit_events', 'INSERT') as p`,
				)
			)[0]?.p,
		).toBe(false);
	} finally {
		await c.end();
		await scratch.admin(`ALTER ROLE ${roles.runtime_role} NOCREATEROLE`);
		await dropTestRole(extra);
		// Restores the INSERT the marker took away (and anything a failed run left).
		await applyStatementsAsOwner();
	}
});

test("applying the grants twice is harmless", async () => {
	await applyStatementsAsOwner();
	await expectAuditTrailRefusals();
});
