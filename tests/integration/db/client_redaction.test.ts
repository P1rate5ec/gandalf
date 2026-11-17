import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	captureLogger,
	clientOf,
	openPg,
	rejection,
	unavailable,
} from "../../support/db_edge.js";
import {
	DROP,
	errorAction,
	type FakePgServer,
	OK,
	SILENT,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { until } from "../../support/until.js";

/**
 * DB-11: no log line or error message of the database client contains the connection
 * string, a password or a query parameter. Each failure the client types is produced
 * against a fake server whose URL carries a marked password, with a marked parameter.
 *
 * Scope: the client's own errors and log lines. drizzle-orm wraps every failed query in
 * its DrizzleQueryError, whose message includes the SQL text and parameters by design;
 * that wrapper is checked here only to the extent that the typed error inside it is clean
 * (see the report, "outside the scope").
 */

const PASSWORD = "Pw-Redact-7f3a";
const PARAM = "Param-Redact-91c2";

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];
afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

function renderings(value: unknown): string[] {
	// What console.log and a JSON logger would print (non-enumerable fields stay hidden, as
	// the driver itself hides the password).
	const out = [inspect(value, { depth: 10 }), String(value)];
	try {
		out.push(JSON.stringify(value) ?? "");
	} catch {
		// circular: inspect covers it
	}
	if (value instanceof Error) out.push(value.message, value.stack ?? "");
	return out;
}

function expectClean(value: unknown, url: string, label: string): void {
	for (const text of renderings(value)) {
		expect(text, label).not.toContain(PASSWORD);
		expect(text, label).not.toContain(PARAM);
		expect(text, label).not.toContain(url);
		expect(text, label).not.toContain(encodeURIComponent(PASSWORD));
	}
}

async function open(url: string, options: Record<string, unknown> = {}) {
	const handle = await openPg(url, options);
	handles.push(handle);
	return handle;
}

describe("DB-11 the client's errors and logs carry no secret and no parameter", () => {
	test("DB-11 every typed outage, the closed error and the idle-error log line are clean", {
		timeout: 30_000,
	}, async () => {
		fake = await startFakePgServer({
			respond: (s) =>
				s.includes("hang")
					? SILENT
					: s.includes("drop")
						? DROP
						: s.includes("cancel")
							? errorAction("57014")
							: OK,
		});
		const url = fake.url(PASSWORD);
		const log = captureLogger();
		const handle = await open(url, { logger: log.logger });
		const pool = clientOf(handle) as {
			query(text: string, values: unknown[]): Promise<unknown>;
			idleCount: number;
		};

		const cases: [string, () => Promise<unknown>][] = [
			["read deadline", () => pool.query("select 'hang', $1::text", [PARAM])],
			["connection lost", () => pool.query("select 'drop', $1::text", [PARAM])],
			[
				"statement timeout",
				() => pool.query("select 'cancel', $1::text", [PARAM]),
			],
		];
		for (const [label, run] of cases) {
			const { error } = await rejection(run);
			expect(unavailable(error), label).toBeDefined();
			expectClean(error, url, label);
		}

		// The drizzle path: the typed error inside drizzle's wrapper is clean.
		const wrapped = await rejection(() =>
			handle.db.execute(sql`select 'hang', ${PARAM}::text`),
		);
		expectClean(unavailable(wrapped.error), url, "typed error under drizzle");

		// An idle connection error is logged without the URL or password.
		await pool.query("select 1", []);
		await until(() => pool.idleCount >= 1);
		for (const c of fake.connections) if (!c.closed) c.drop();
		await until(() => log.entries.length > 0);
		expectClean(log.entries, url, "log lines");

		// The handle and its pool, if someone inspects or logs them, do not show the password.
		expectClean(handle, url, "the handle");

		await handle.close();
		const closed = await rejection(() =>
			pool.query("select $1::text", [PARAM]),
		);
		expect((closed.error as Error).name).toBe("DatabaseClosedError");
		expectClean(closed.error, url, "closed");
	});

	test("DB-11 a connect timeout and a refused connection are clean", {
		timeout: 30_000,
	}, async () => {
		fake = await startFakePgServer();
		fake.startup = "silent";
		const url = fake.url(PASSWORD);
		const handle = await open(url);
		const timeout = await rejection(() =>
			handle.db.execute(sql`select ${PARAM}::text`),
		);
		expect(unavailable(timeout.error)?.reason).toBe("connect_timeout");
		expectClean(unavailable(timeout.error), url, "connect timeout");

		const port = fake.port;
		await fake.close();
		fake = undefined;
		const refusedUrl = `postgres://fakeuser:${PASSWORD}@127.0.0.1:${port}/fakedb`;
		const refusedHandle = await open(refusedUrl);
		const pool = clientOf(refusedHandle) as {
			query(text: string, values: unknown[]): Promise<unknown>;
		};
		const refused = await rejection(() =>
			pool.query("select $1::text", [PARAM]),
		);
		expect(unavailable(refused.error)?.reason).toBe("connect_failed");
		expectClean(refused.error, refusedUrl, "refused");
	});

	test("DB-11 an unusable connection string is refused without echoing it", async () => {
		for (const url of [
			`postgres://u:${PASSWORD}@127.0.0.1:99999/db`,
			`postgres://u:${PASSWORD}@[bad/db`,
			`mysql://u:${PASSWORD}@127.0.0.1/db`,
			` postgres://u:${PASSWORD}@127.0.0.1/db`,
			`postgres://u:${PASSWORD}@127.0.0.1/db?statement_timeout=0`,
		]) {
			const { error } = await rejection(() => openPg(url));
			expect((error as Error).name, url).toBe("DatabaseConfigError");
			expectClean(error, url, "config error");
		}
	});
});
