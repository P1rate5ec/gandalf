import { EventEmitter } from "node:events";
import { sql } from "drizzle-orm";
import {
	integer,
	pgMaterializedView,
	pgTable,
	text,
} from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Database } from "../../../src/db/client.js";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";
import {
	clientOf,
	inChain,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	type FakePgServer,
	OK,
	SILENT,
	startFakePgServer,
} from "../../support/fake_pg_server.js";

/**
 * DB-9 (D-031): every query form the client exposes goes through the bounded path, proved
 * by enumeration. Each table below lists every function reachable on an object the client
 * hands out; a form that can send SQL is run against a server that never answers and must
 * end in the typed read-deadline error. A function added to any of these objects (by this
 * repository or by a driver upgrade) is unclassified and fails the enumeration test.
 */

const LIMITS = {
	// Generous: these tests provoke the read deadline (200 ms) and must never meet this one first.
	connectTimeoutMs: 30_000,
	statementTimeoutMs: 100,
	lockTimeoutMs: 50,
	readDeadlineMs: 200,
	idleInTransactionTimeoutMs: 1_000,
	maintenanceTimeoutMs: 1_000,
};
const FORM_TEST = { timeout: 20_000 };

const t = pgTable("dbedge_t", { id: integer("id"), v: text("v") });
const mv = pgMaterializedView("dbedge_mv", { id: integer("id") }).existing();

/** Every function-valued name per object in the prototype chain, `constructor` excluded. */
function functionsByLevel(
	object: object,
): { level: object; names: string[] }[] {
	const levels: { level: object; names: string[] }[] = [];
	let current: object | null = object;
	while (current !== null && current !== Object.prototype) {
		const names: string[] = [];
		for (const key of Reflect.ownKeys(current)) {
			if (key === "constructor") continue;
			const d = Object.getOwnPropertyDescriptor(current, key);
			if (d !== undefined && typeof d.value === "function")
				names.push(String(key));
		}
		levels.push({ level: current, names: names.sort() });
		current = Object.getPrototypeOf(current);
	}
	return levels;
}

const EVENT_EMITTER = new Set(
	Object.getOwnPropertyNames(EventEmitter.prototype).filter(
		(n) => n !== "constructor",
	),
);

/** Every function on `object`, except EventEmitter's own (events never send SQL). */
function allFunctions(object: object): string[] {
	const names = new Set<string>();
	for (const { level, names: own } of functionsByLevel(object)) {
		for (const n of own)
			if (!(level === EventEmitter.prototype && EVENT_EMITTER.has(n)))
				names.add(n);
	}
	return [...names].sort();
}

let fake: FakePgServer;
let handle: Awaited<ReturnType<typeof openPg>>;
let db: Database;

/** Statements hang unless they open a transaction or a savepoint. */
const respond = (s: string) => (/^\s*(begin|savepoint)/i.test(s) ? OK : SILENT);

beforeAll(async () => {
	fake = await startFakePgServer({ respond });
	handle = await openPg(fake.url(), { limits: LIMITS });
	db = handle.db;
});
afterAll(async () => {
	await handle.close().catch(() => undefined);
	await fake.close();
});

async function expectBounded(run: () => Promise<unknown>): Promise<void> {
	const { error } = await rejection(run);
	expect(unavailable(error)?.reason).toBe("read_deadline");
	expect(isDatabaseUnavailable(error)).toBe(true);
}

type Runnable = (db: Database) => Promise<unknown>;

/** The drizzle database: each SQL form, run as a caller would. */
const DB_FORMS: Record<string, Runnable> = {
	execute: (d) => d.execute(sql`select 'hang'`),
	select: (d) => d.select().from(t),
	selectDistinct: (d) => d.selectDistinct().from(t),
	selectDistinctOn: (d) => d.selectDistinctOn([t.id]).from(t),
	insert: (d) => d.insert(t).values({ id: 1, v: "x" }),
	update: (d) => d.update(t).set({ v: "y" }),
	delete: (d) => d.delete(t),
	$count: async (d) => await d.$count(t),
	with: (d) => {
		const c = d.$with("c").as(d.select().from(t));
		return d.with(c).select().from(c);
	},
	refreshMaterializedView: (d) => d.refreshMaterializedView(mv),
	transaction: (d) => d.transaction(async (tx) => tx.execute(sql`select 1`)),
};
const DB_NOT_SQL: Record<string, string> = {
	$with: "builds a CTE definition; it is executed only through with()",
};

describe("DB-9 the drizzle database", () => {
	test("DB-9 every function on the database object is classified", () => {
		expect(allFunctions(db)).toEqual(
			[...Object.keys(DB_FORMS), ...Object.keys(DB_NOT_SQL)].sort(),
		);
	});

	test.each(Object.keys(DB_FORMS))(
		"DB-9 db.%s is bounded",
		FORM_TEST,
		async (name) => {
			const run = DB_FORMS[name];
			if (run === undefined) throw new Error("no form");
			await expectBounded(() => run(db));
		},
	);

	test(
		"DB-9 the relational query API is bounded, and every table shares one builder",
		FORM_TEST,
		async () => {
			const query = db.query as unknown as Record<
				string,
				{ findMany(): Promise<unknown>; findFirst(): Promise<unknown> }
			>;
			const tables = Object.keys(query);
			expect(tables.length).toBeGreaterThan(0);
			const protos = new Set(
				tables.map((k) => Object.getPrototypeOf(query[k])),
			);
			expect(protos.size).toBe(1);
			const builder = query[tables[0] ?? ""];
			if (builder === undefined) throw new Error("no table");
			expect(allFunctions(builder)).toEqual(["findFirst", "findMany"]);
			await expectBounded(() => builder.findMany());
			await expectBounded(() => builder.findFirst());
		},
	);
});

/** Inside a transaction: the same forms, plus the transaction-only ones. */
const TX_FORMS: Record<string, Runnable> = {
	...Object.fromEntries(
		Object.entries(DB_FORMS).filter(([n]) => n !== "transaction"),
	),
	transaction: (d) => d.transaction(async (sp) => sp.execute(sql`select 2`)),
	setTransaction: (d) =>
		(
			d as unknown as { setTransaction(c: object): Promise<void> }
		).setTransaction({
			isolationLevel: "serializable",
		}),
	rollback: async (d) => {
		(d as unknown as { rollback(): never }).rollback();
	},
};
const TX_NOT_SQL: Record<string, string> = {
	...DB_NOT_SQL,
	getTransactionConfigSQL: "renders SQL text; sends nothing",
};

describe("DB-9 a transaction", () => {
	test(
		"DB-9 every function on a transaction is classified",
		FORM_TEST,
		async () => {
			let names: string[] = [];
			await rejection(() =>
				db.transaction(async (tx) => {
					names = allFunctions(tx);
					await tx.execute(sql`select 'hang'`);
				}),
			);
			expect(names).toEqual(
				[...Object.keys(TX_FORMS), ...Object.keys(TX_NOT_SQL)].sort(),
			);
		},
	);

	test.each(Object.keys(TX_FORMS))(
		"DB-9 tx.%s is bounded",
		FORM_TEST,
		async (name) => {
			const run = TX_FORMS[name];
			if (run === undefined) throw new Error("no form");
			await expectBounded(() =>
				db.transaction(async (tx) => run(tx as unknown as Database)),
			);
		},
	);
});

type Callback = (error: unknown, result?: unknown) => void;
interface Queryable {
	query(...args: unknown[]): unknown;
}
const viaCallback = (start: (cb: Callback) => void) =>
	new Promise((resolve, reject) =>
		start((error, result) => (error ? reject(error) : resolve(result))),
	);

/** The forms `query` accepts, on the pool and on a checked-out client alike. */
const QUERY_FORMS: Record<string, (q: Queryable) => Promise<unknown>> = {
	"query(text)": (q) => q.query("select 'hang'") as Promise<unknown>,
	"query(text, values)": (q) =>
		q.query("select $1::text", ["hang"]) as Promise<unknown>,
	"query(config)": (q) =>
		q.query({ text: "select 'hang'" }) as Promise<unknown>,
	"query(config with values)": (q) =>
		q.query({ text: "select $1::text", values: ["hang"] }) as Promise<unknown>,
	"query(text, callback)": (q) =>
		viaCallback((cb) => q.query("select 'hang'", cb)),
	"query(text, values, callback)": (q) =>
		viaCallback((cb) => q.query("select $1::text", ["hang"], cb)),
	"query(config, callback)": (q) =>
		viaCallback((cb) => q.query({ text: "select 'hang'" }, cb)),
	"query(config carrying its own callback)": (q) =>
		viaCallback((cb) => q.query({ text: "select 'hang'", callback: cb })),
};

interface Pool extends Queryable {
	Client: { prototype: object };
	connect(): Promise<Queryable & { release(e?: unknown): void }>;
	connect(
		cb: (e: unknown, c?: Queryable & { release(e?: unknown): void }) => void,
	): void;
}
const pool = () => clientOf(handle) as Pool;

/** pg.Pool's own methods: each is shadowed by the bounded pool or is internal plumbing. */
const PG_POOL: Record<string, string> = {
	connect: "shadowed by the bounded pool",
	query: "shadowed by the bounded pool",
	end: "shadowed by the bounded pool",
	newClient: "internal: builds a bounded client, whose connect is bounded",
	_acquireClient: "internal: hands out a connected client",
	_afterConnect: "internal: after a bounded connect",
	_isAboveMin: "internal: counting",
	_isFull: "internal: counting",
	_promiseTry: "internal: promise helper",
	_pulseQueue: "internal: queue of waiting connects",
	_release: "internal: release",
	_releaseOnce: "internal: release",
	_remove: "internal: ends a client",
};
const POOL_INSTANCE: Record<string, string> = {
	Client: "the bounded client class",
	Promise: "the promise constructor",
	log: "pg-pool's debug hook (a no-op)",
};

describe("DB-9 the pool (db.$client)", () => {
	test("DB-9 every function on the pool is classified", () => {
		const levels = functionsByLevel(pool());
		const [instance, bounded, pgWrapper, pgPool] = levels;
		expect(instance?.names).toEqual(Object.keys(POOL_INSTANCE).sort());
		expect(bounded?.names).toEqual(["connect", "end", "query"]);
		// pg's own `BoundPool` (binds pg.Client into pg-pool): a constructor only.
		expect(pgWrapper?.names).toEqual([]);
		expect(pgPool?.names).toEqual(Object.keys(PG_POOL).sort());
		expect(levels[4]?.level).toBe(EventEmitter.prototype);
		expect(levels).toHaveLength(5);
	});

	test.each(Object.keys(QUERY_FORMS))(
		"DB-9 pool.%s is bounded",
		FORM_TEST,
		async (name) => {
			const run = QUERY_FORMS[name];
			if (run === undefined) throw new Error("no form");
			await expectBounded(() => run(pool()));
		},
	);

	test(
		"DB-9 pool.connect() then client.query is bounded",
		FORM_TEST,
		async () => {
			const c = await pool().connect();
			try {
				await expectBounded(() => c.query("select 'hang'") as Promise<unknown>);
			} finally {
				c.release();
			}
		},
	);

	test(
		"DB-9 pool.connect(callback) then client.query is bounded",
		FORM_TEST,
		async () => {
			const c = await new Promise<Queryable & { release(e?: unknown): void }>(
				(resolve, reject) =>
					pool().connect((e, client) =>
						e || client === undefined ? reject(e) : resolve(client),
					),
			);
			try {
				await expectBounded(() => c.query("select 'hang'") as Promise<unknown>);
			} finally {
				c.release();
			}
		},
	);
});

/** pg.Client's own methods: each is shadowed, internal plumbing, or sends no SQL. */
const PG_CLIENT: Record<string, string> = {
	connect: "shadowed by the bounded client",
	query: "shadowed by the bounded client",
	end: "closes the connection; sends no SQL",
	cancel: "sends a cancel request on a new connection; no SQL",
	escapeIdentifier: "string helper",
	escapeLiteral: "string helper",
	getStartupConf: "builds the start-up parameters",
	getTransactionStatus: "reads state",
	getTypeParser: "type parsers",
	setTypeParser: "type parsers",
	ref: "socket ref",
	unref: "socket unref",
	_attachListeners: "internal: protocol listeners",
	_connect: "internal: reached only from connect",
	_errorAllQueries: "internal: fails queued queries",
	_getActiveQuery: "internal: reads state",
	_getPassword: "internal: authentication",
	_handleAuthCleartextPassword: "internal: authentication",
	_handleAuthMD5Password: "internal: authentication",
	_handleAuthSASL: "internal: authentication",
	_handleAuthSASLContinue: "internal: authentication",
	_handleAuthSASLFinal: "internal: authentication",
	_handleBackendKeyData: "internal: protocol",
	_handleCommandComplete: "internal: protocol",
	_handleCopyData: "internal: protocol",
	_handleCopyInResponse: "internal: protocol",
	_handleDataRow: "internal: protocol",
	_handleEmptyQuery: "internal: protocol",
	_handleErrorEvent: "internal: protocol",
	_handleErrorMessage: "internal: protocol",
	_handleErrorWhileConnecting: "internal: protocol",
	_handleNotice: "internal: protocol",
	_handleNotification: "internal: protocol",
	_handleParseComplete: "internal: protocol",
	_handlePortalSuspended: "internal: protocol",
	_handleReadyForQuery: "internal: protocol",
	_handleRowDescription: "internal: protocol",
	_pulsePipelinedQueryQueue: "internal: reached only from query",
	_pulseQueryQueue: "internal: reached only from query",
};
const CLIENT_INSTANCE: Record<string, string> = {
	_Promise: "the promise constructor",
	release: "set by the pool on checkout: returns the client",
};

describe("DB-9 a checked-out client", () => {
	test("DB-9 every function on a client is classified", FORM_TEST, async () => {
		const c = await pool().connect();
		try {
			const levels = functionsByLevel(c);
			const [instance, bounded, pgClient] = levels;
			expect(instance?.names).toEqual(Object.keys(CLIENT_INSTANCE).sort());
			expect(bounded?.level).toBe(pool().Client.prototype);
			// DR-3 added `end` (the close grace); it sends no SQL.
			expect(bounded?.names).toEqual(["connect", "end", "query"]);
			expect(pgClient?.names).toEqual(Object.keys(PG_CLIENT).sort());
			expect(levels[3]?.level).toBe(EventEmitter.prototype);
			expect(levels).toHaveLength(4);
		} finally {
			c.release();
		}
	});

	test.each(Object.keys(QUERY_FORMS))(
		"DB-9 client.%s is bounded",
		FORM_TEST,
		async (name) => {
			const run = QUERY_FORMS[name];
			if (run === undefined) throw new Error("no form");
			const c = await pool().connect();
			try {
				await expectBounded(() => run(c));
			} finally {
				c.release();
			}
		},
	);

	test(
		"DB-9 a per-query query_timeout (node-postgres's own, unsafe read timeout) is refused",
		FORM_TEST,
		async () => {
			const c = await pool().connect();
			try {
				let thrown: unknown;
				try {
					c.query({ text: "select 1", query_timeout: 1 });
				} catch (error) {
					thrown = error;
				}
				expect(inChain(thrown, "DatabaseUsageError")).toBeDefined();
			} finally {
				c.release();
			}
		},
	);

	test(
		"DB-9 a submittable query object (cursor, stream) is refused, not run unbounded",
		FORM_TEST,
		async () => {
			const c = await pool().connect();
			try {
				const submittable = { submit: () => undefined };
				let thrown: unknown;
				try {
					c.query(submittable);
				} catch (error) {
					thrown = error;
				}
				expect(inChain(thrown, "DatabaseUsageError")).toBeDefined();
				expect(isDatabaseUnavailable(thrown)).toBe(false);
			} finally {
				c.release();
			}
		},
	);
});

describe("DB-9 the handle", () => {
	test("DB-9 the handle exposes no query form besides db", () => {
		const own = Object.keys(handle).sort();
		expect(own).toEqual(["close", "db", "driver", "health"]);
		const fns = own.filter(
			(k) =>
				typeof (handle as unknown as Record<string, unknown>)[k] === "function",
		);
		expect(fns).toEqual(["close", "health"]);
	});
});
