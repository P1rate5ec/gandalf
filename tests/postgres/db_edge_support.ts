import { randomBytes } from "node:crypto";
import {
	createConnection,
	createServer,
	type Server,
	type Socket,
} from "node:net";
import pg from "pg";

/**
 * Harness for the database client's real-server proofs (tests/postgres/db_edge.pgtest.ts):
 * one scratch database per file, created and dropped here (never another lane's), and a
 * loopback TCP proxy that can stop forwarding (a silent server) or cut every connection
 * (a dropped one) without touching the PostgreSQL server itself.
 *
 * The admin URL comes from PG_TEST_ADMIN_URL and is never printed; errors raised here
 * carry a code only.
 */

const SCRATCH = /^dbedge_[0-9a-f]{16}$/;
const ignore = (): void => {};

export function adminUrl(): string {
	const url = process.env.PG_TEST_ADMIN_URL;
	if (!url)
		throw new Error("PG_TEST_ADMIN_URL is not set (run through pnpm test:pg)");
	return url;
}

/** The admin URL pointed at another database and, optionally, another port on loopback. */
export function urlFor(database: string, port?: number): string {
	const url = new URL(adminUrl());
	url.pathname = `/${database}`;
	if (port !== undefined) {
		url.hostname = "127.0.0.1";
		url.port = String(port);
	}
	return url.toString();
}

function codeOf(error: unknown): string {
	const code = (error as { code?: unknown } | undefined)?.code;
	return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code)
		? code
		: "no code";
}

async function asAdmin<T>(
	database: string | undefined,
	work: (c: pg.Client) => Promise<T>,
): Promise<T> {
	const c = new pg.Client({
		connectionString: database === undefined ? adminUrl() : urlFor(database),
		connectionTimeoutMillis: 5_000,
	});
	c.on("error", ignore);
	try {
		await c.connect();
		return await work(c);
	} catch (error) {
		throw new Error(`db_edge harness: admin step failed (${codeOf(error)})`);
	} finally {
		await c.end().catch(ignore);
	}
}

export interface ScratchDatabase {
	readonly name: string;
	/** A query on the scratch database as the admin login (a separate connection). */
	admin(text: string, values?: unknown[]): Promise<Record<string, unknown>[]>;
	drop(): Promise<void>;
}

export async function createScratchDatabase(): Promise<ScratchDatabase> {
	const name = `dbedge_${randomBytes(8).toString("hex")}`;
	if (!SCRATCH.test(name)) throw new Error("scratch name");
	await asAdmin(undefined, (c) => c.query(`create database "${name}"`));
	return {
		name,
		admin: (text, values) =>
			asAdmin(name, async (c) => (await c.query(text, values)).rows),
		drop: () =>
			asAdmin(undefined, (c) =>
				c.query(`drop database if exists "${name}" with (force)`),
			).then(() => undefined),
	};
}

export interface TcpProxy {
	readonly port: number;
	/** Stops forwarding in both directions; connections stay open (a silent server). */
	freeze(): void;
	thaw(): void;
	/** Accepts new connections but never connects them upstream (a black hole). */
	blackhole(on: boolean): void;
	/** Destroys every proxied connection (a dropped connection). */
	cut(): void;
	readonly accepted: number;
	close(): Promise<void>;
}

/**
 * A loopback proxy to the PostgreSQL server named by PG_TEST_ADMIN_URL. `replyDelayMs`
 * holds every chunk from the server for that long (in order), so each round trip takes at
 * least that long: a slow link, with the server itself untouched.
 */
export async function startProxy(
	options: { replyDelayMs?: number } = {},
): Promise<TcpProxy> {
	const replyDelayMs = options.replyDelayMs ?? 0;
	const upstream = new URL(adminUrl());
	const upstreamPort = Number(upstream.port || "5432");
	const upstreamHost =
		upstream.hostname === "localhost" ? "127.0.0.1" : upstream.hostname;
	if (
		upstreamHost !== "127.0.0.1" &&
		upstreamHost !== "::1" &&
		upstreamHost !== "[::1]"
	)
		throw new Error("db_edge harness: the test server must be on loopback");
	let frozen = false;
	let hole = false;
	let accepted = 0;
	const sockets = new Set<Socket>();
	const server: Server = createServer((downstream) => {
		accepted++;
		sockets.add(downstream);
		downstream.on("error", ignore);
		downstream.on("close", () => sockets.delete(downstream));
		if (hole) return;
		const up = createConnection({ host: upstreamHost, port: upstreamPort });
		sockets.add(up);
		up.on("error", ignore);
		up.on("close", () => {
			sockets.delete(up);
			downstream.destroy();
		});
		downstream.on("close", () => up.destroy());
		downstream.on("data", (chunk) => {
			if (!frozen) up.write(chunk);
		});
		up.on("data", (chunk) => {
			if (frozen) return;
			if (replyDelayMs === 0) downstream.write(chunk);
			else
				setTimeout(() => {
					if (!downstream.destroyed) downstream.write(chunk);
				}, replyDelayMs);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string")
		throw new Error("proxy port");
	return {
		port: address.port,
		freeze: () => {
			frozen = true;
		},
		thaw: () => {
			frozen = false;
		},
		blackhole: (on) => {
			hole = on;
		},
		cut: () => {
			for (const s of sockets) s.destroy();
		},
		get accepted() {
			return accepted;
		},
		close: () =>
			new Promise<void>((resolve) => {
				for (const s of sockets) s.destroy();
				server.close(() => resolve());
			}),
	};
}
