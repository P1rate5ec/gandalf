import { sql } from "drizzle-orm";
import { runtimeRoleStatements } from "../../src/db/runtime_role.js";
import { createScratchPg, type ScratchPg, sqlState } from "./support.js";

/**
 * Shared set-up for the amendment-2 bypass proofs (runtime_role_bypass*.pgtest.ts): one
 * scratch database per test file, the eight statements applied by the owner, and one audit
 * row written by the runtime role so DELETE and UPDATE reach the row trigger.
 *
 * Invariant 12: every role here is NOLOGIN and has no password; the admin URL is never
 * printed (support.ts raises codes only).
 */
export interface BypassScratch {
	readonly scratch: ScratchPg;
	readonly roles: { runtime_role: string; owner_role: string };
	readonly hex: string;
	readonly runtime: string;
	readonly owner: string;
	/** As the admin login on the scratch database (the checker's query function). */
	q(statement: string, params: unknown[]): Promise<Record<string, unknown>[]>;
	admin(statement: string): Promise<Record<string, unknown>[]>;
	applyStatementsAsOwner(): Promise<void>;
	/** "ok" or the first SQLSTATE; one session, always rolled back, so nothing it does stays. */
	bypass(as: "runtime" | "owner", ...statements: string[]): Promise<string>;
	/** Idempotent: hands back anything the role owns, drops its grants here, drops it. */
	dropRole(name: string): Promise<void>;
	/** has_table_privilege(runtime, table, kind). */
	privilege(table: string, kind: string): Promise<unknown>;
	/** Backstop for roles a test creates, then the scratch database and its roles. */
	close(testRoles: readonly string[]): Promise<void>;
}

export async function openBypassScratch(
	adminUrl: string,
): Promise<BypassScratch> {
	const scratch = await createScratchPg(adminUrl);
	const runtime = scratch.runtime_role;
	const owner = scratch.owner_role;
	const roles = { runtime_role: runtime, owner_role: owner };
	const q = (statement: string, params: unknown[]) =>
		scratch.admin(statement, params);
	const admin = (statement: string) => scratch.admin(statement);

	const applyStatementsAsOwner = async (): Promise<void> => {
		const c = await scratch.client("owner");
		try {
			for (const statement of runtimeRoleStatements(roles)) {
				await c.query(statement);
			}
		} finally {
			await c.end();
		}
	};

	const dropRole = async (name: string): Promise<void> => {
		const found = await q("select 1 from pg_roles where rolname = $1", [name]);
		if (found.length === 0) return;
		await admin(`REASSIGN OWNED BY ${name} TO ${owner}`);
		await admin(`DROP OWNED BY ${name}`);
		await admin(`DROP ROLE ${name}`);
	};

	try {
		await applyStatementsAsOwner();
		const conn = scratch.connect("runtime", 1);
		try {
			await conn.db.execute(
				sql`insert into audit_events (actor_type, action) values ('system', 'w1_seed')`,
			);
		} finally {
			await conn.close();
		}
	} catch (e) {
		await scratch.drop().catch(() => undefined);
		throw e;
	}

	return {
		scratch,
		roles,
		hex: scratch.database.slice("w1_".length),
		runtime,
		owner,
		q,
		admin,
		applyStatementsAsOwner,
		dropRole,
		async bypass(as, ...statements) {
			const conn = scratch.connect(as, 1);
			try {
				await conn.db.execute(sql`begin`);
				for (const statement of statements) {
					const state = await sqlState(conn, statement);
					if (state !== "ok") return state;
				}
				return "ok";
			} finally {
				await conn.db.execute(sql`rollback`).catch(() => undefined);
				await conn.close();
			}
		},
		async privilege(table, kind) {
			const rows = await q("select has_table_privilege($1, $2, $3) as p", [
				runtime,
				table,
				kind,
			]);
			return rows[0]?.p;
		},
		async close(testRoles) {
			try {
				for (const name of testRoles) {
					await dropRole(name).catch(() => undefined);
				}
			} finally {
				await scratch.drop();
			}
		},
	};
}
