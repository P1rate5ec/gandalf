import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import { type Database, migrate } from "../../src/db/client.js";
import * as schema from "../../src/db/schema.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { START } from "../integration/services/support.js";

/**
 * Harness for proofs that need a real PostgreSQL 15+ server (`pnpm test:pg`).
 *
 * Invariant 12: no password is ever created, chosen or typed here. The scratch roles
 * are NOLOGIN; every session logs in with the admin URL Bobby supplies and takes a
 * role through the `role` connection option. The admin URL is never printed, and
 * every error this harness raises itself carries only a code, never a driver message.
 */
export interface ScratchPg {
	readonly database: string;
	readonly owner_role: string;
	readonly runtime_role: string;
	connect(
		as: "owner" | "runtime",
		max?: number,
	): { db: Database; close(): Promise<void> };
	/** One connected session with the same role option; the caller ends it. */
	client(as: "owner" | "runtime"): Promise<pg.Client>;
	/** On the scratch database, as the admin login. */
	admin(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
	drop(): Promise<void>;
}

const CONNECT_TIMEOUT_MS = 5_000;
const POOL_END_WAIT_MS = 10_000;
/** Every name interpolated into SQL is a fixed prefix plus hex generated here. */
const SCRATCH_NAME = /^w1_(?:owner_|runtime_)?[0-9a-f]{16}$/;

/** Idle sessions die when drop() terminates them; that is expected, not a test failure. */
const ignore = (): void => {};

/** `code` on the error or on its `cause` (drizzle wraps driver errors). */
export function errorCode(e: unknown): string | undefined {
	for (const candidate of [e, (e as { cause?: unknown } | undefined)?.cause]) {
		const code = (candidate as { code?: unknown } | undefined)?.code;
		if (typeof code === "string") return code;
	}
	return undefined;
}

/** SQLSTATE of the error the statement raises, or "ok". */
export async function sqlState(
	conn: { db: Database },
	statement: string,
): Promise<string> {
	try {
		await conn.db.execute(statement);
		return "ok";
	} catch (e) {
		const code = errorCode(e);
		if (code !== undefined && /^[0-9A-Z]{5}$/.test(code)) return code;
		throw harnessError("sqlState: the statement failed without a SQLSTATE", e);
	}
}

/** ManualClock(START), SequentialIdGenerator, the parsed config. */
export function pgServiceDeps(db: Database, rawConfig: unknown): ServiceDeps {
	return {
		db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config: parseBusinessConfig(rawConfig),
	};
}

/** Creates NOLOGIN roles w1_owner_<hex>, w1_runtime_<hex> and database w1_<hex> OWNER the owner role; migrates as the owner. */
export async function createScratchPg(adminUrl: string): Promise<ScratchPg> {
	const hex = randomBytes(8).toString("hex");
	const database = scratchName(`w1_${hex}`);
	const owner_role = scratchName(`w1_owner_${hex}`);
	const runtime_role = scratchName(`w1_runtime_${hex}`);
	const scratchUrl = urlForDatabase(adminUrl, database);
	const roleOf = (as: "owner" | "runtime") =>
		as === "owner" ? owner_role : runtime_role;
	const pools = new Set<pg.Pool>();

	const openPool = (role: string | undefined, max?: number): pg.Pool => {
		const pool = new pg.Pool({
			connectionString: scratchUrl,
			connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
			...(max !== undefined ? { max } : {}),
			...(role !== undefined ? { options: `-c role=${role}` } : {}),
		});
		pool.on("error", ignore);
		pools.add(pool);
		return pool;
	};
	const endPool = async (pool: pg.Pool): Promise<void> => {
		if (!pools.delete(pool)) return;
		await pool.end();
	};

	/** Every step is attempted even if an earlier one failed; failures are reported together, codes only. */
	const dropAll = async (): Promise<void> => {
		const failed: string[] = [];
		const attempt = async (
			step: string,
			statement: string,
			params?: unknown[],
		) => {
			try {
				await withAdmin(adminUrl, step, (c) => c.query(statement, params));
			} catch (e) {
				failed.push(`${step} (${errorCode(e) ?? "no code"})`);
			}
		};
		// Terminate first: a session stuck in a lock wait would otherwise hold pool.end().
		await attempt(
			"terminate sessions",
			"select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
			[database],
		);
		await within(
			Promise.allSettled([...pools].map((pool) => endPool(pool))),
			POOL_END_WAIT_MS,
		);
		await attempt(
			"drop database",
			`drop database if exists ${ident(database)} with (force)`,
		);
		await attempt(
			"drop runtime role",
			`drop role if exists ${ident(runtime_role)}`,
		);
		await attempt(
			"drop owner role",
			`drop role if exists ${ident(owner_role)}`,
		);
		if (failed.length > 0) {
			throw new Error(`drop: failed steps: ${failed.join("; ")}`);
		}
	};

	try {
		await withAdmin(
			adminUrl,
			"createScratchPg: roles and database",
			async (c) => {
				await c.query(`create role ${ident(owner_role)} nologin`);
				await c.query(`create role ${ident(runtime_role)} nologin`);
				// The admin login must be a member to take either role (SET ROLE rules).
				await c.query(`grant ${ident(owner_role)} to current_user`);
				await c.query(`grant ${ident(runtime_role)} to current_user`);
				await c.query(
					`create database ${ident(database)} owner ${ident(owner_role)}`,
				);
			},
		);
		const migrator = openPool(owner_role, 1);
		try {
			await migrate(drizzle(migrator, { schema }));
		} catch (e) {
			throw harnessError("createScratchPg: migrate as the owner", e);
		} finally {
			await endPool(migrator);
		}
	} catch (e) {
		await dropAll().catch(ignore);
		throw e;
	}

	const adminPool = openPool(undefined, 2);
	let dropped = false;
	return {
		database,
		owner_role,
		runtime_role,
		connect(as, max) {
			const pool = openPool(roleOf(as), max);
			return {
				db: drizzle(pool, { schema }),
				close: () => endPool(pool),
			};
		},
		async client(as) {
			const c = new pg.Client({
				connectionString: scratchUrl,
				connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
				options: `-c role=${roleOf(as)}`,
			});
			c.on("error", ignore);
			try {
				await c.connect();
			} catch (e) {
				throw harnessError("client: connect", e);
			}
			return c;
		},
		async admin(statement, params) {
			try {
				const result = await adminPool.query(statement, params);
				return result.rows as Record<string, unknown>[];
			} catch (e) {
				throw harnessError("admin: query", e);
			}
		},
		async drop() {
			if (dropped) return;
			dropped = true;
			await dropAll();
		},
	};
}

function scratchName(name: string): string {
	if (!SCRATCH_NAME.test(name)) throw new Error("scratch name is not w1_<hex>");
	return name;
}

/** A double-quoted identifier; only names built by scratchName reach SQL. */
function ident(name: string): string {
	return `"${scratchName(name)}"`;
}

const URL_FORM_REQUIRED =
	"createScratchPg: PG_TEST_ADMIN_URL must be a postgres:// or postgresql:// URL with a host (a socket-directory form is not supported by the test harness)";

/** The admin URL pointed at another database. Refuses URLs whose parameters would override the harness's choices. Never echoes the URL. */
function urlForDatabase(adminUrl: string, database: string): string {
	let url: URL;
	try {
		url = new URL(adminUrl);
	} catch {
		throw new Error(URL_FORM_REQUIRED);
	}
	if (
		(url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
		url.hostname === "" ||
		url.searchParams.has("host")
	) {
		throw new Error(URL_FORM_REQUIRED);
	}
	if (url.searchParams.has("options")) {
		// The driver lets a URL `options` parameter replace the role option.
		throw new Error(
			"createScratchPg: PG_TEST_ADMIN_URL must not carry an options parameter",
		);
	}
	url.pathname = `/${database}`;
	return url.toString();
}

/** One admin session on the URL's own database, ended afterwards; errors leave as codes only. */
async function withAdmin<T>(
	adminUrl: string,
	step: string,
	work: (c: pg.Client) => Promise<T>,
): Promise<T> {
	const c = new pg.Client({
		connectionString: adminUrl,
		connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
	});
	c.on("error", ignore);
	let connected = false;
	try {
		await c.connect();
		connected = true;
		return await work(c);
	} catch (e) {
		throw harnessError(step, e);
	} finally {
		if (connected) await within(c.end().catch(ignore), POOL_END_WAIT_MS);
	}
}

/** A new error with the step and the code only: driver messages can name the host or user. */
function harnessError(step: string, e: unknown): Error {
	const raw = errorCode(e);
	const code =
		raw !== undefined && /^[A-Z0-9_]{1,32}$/.test(raw) ? raw : undefined;
	return Object.assign(new Error(`${step} failed (${code ?? "no code"})`), {
		code,
	});
}

/** Waits for `work`, but never longer than `ms`. */
async function within(work: Promise<unknown>, ms: number): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	await Promise.race([
		work,
		new Promise((resolve) => {
			timer = setTimeout(resolve, ms);
		}),
	]);
	clearTimeout(timer);
}
