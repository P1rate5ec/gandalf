import { performance } from "node:perf_hooks";
import * as client from "../../src/db/client.js";

/**
 * Shared helpers for the database client's bound tests (CORE-9 / SEC-1, D-031). They read
 * the client module through a namespace so that, before the client had these features, a
 * test failed on its assertion instead of the whole file failing to import.
 */

/** Short bounds so the proofs run fast; inside the ranges the environment accepts. */
export const FAST_LIMITS = {
	connectTimeoutMs: 300,
	statementTimeoutMs: 300,
	lockTimeoutMs: 200,
	readDeadlineMs: 600,
	idleInTransactionTimeoutMs: 1_000,
	maintenanceTimeoutMs: 2_000,
} as const;

export type LogEntry = {
	readonly fields: Record<string, unknown>;
	readonly message: string;
};

export function captureLogger(): {
	entries: LogEntry[];
	logger: { warn(fields: Record<string, unknown>, message: string): void };
} {
	const entries: LogEntry[] = [];
	return {
		entries,
		logger: { warn: (fields, message) => entries.push({ fields, message }) },
	};
}

type AnyHandle = Awaited<ReturnType<typeof client.createDatabase>> & {
	health?: () => { ok: boolean; reason?: string };
};

/** createDatabase with options the client may not know yet (they are ignored before the change). */
export async function openPg(
	connectionString: string,
	options: Record<string, unknown> = {},
): Promise<AnyHandle> {
	const create = client.createDatabase as (o: unknown) => Promise<AnyHandle>;
	return create({ connectionString, limits: FAST_LIMITS, ...options });
}

/** drizzle's `$client` (the pool), which the `Database` type does not declare. */
export function clientOf(handle: { db: unknown }): unknown {
	return (handle.db as { $client: unknown }).$client;
}

/** The first error named `name` in the cause chain. */
export function inChain(
	error: unknown,
	name: string,
): (Error & Record<string, unknown>) | undefined {
	let current: unknown = error;
	for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
		if (current.name === name)
			return current as Error & Record<string, unknown>;
		current = current.cause;
	}
	return undefined;
}

/** The typed outage error in the chain, or undefined. */
export const unavailable = (error: unknown) =>
	inChain(error, "DatabaseUnavailableError");

/** Awaits a promise expected to reject; returns the error and how long it took. */
export async function rejection(
	work: () => Promise<unknown>,
): Promise<{ error: unknown; ms: number }> {
	const started = performance.now();
	try {
		await work();
	} catch (error) {
		return { error, ms: performance.now() - started };
	}
	throw new Error("expected a rejection");
}

/** Records unhandled rejections and uncaught exceptions while `work` runs (and a tick after). */
export async function watchProcess<T>(
	work: () => Promise<T>,
): Promise<{ result: T; unhandled: unknown[]; uncaught: unknown[] }> {
	const unhandled: unknown[] = [];
	const uncaught: unknown[] = [];
	const onRejection = (reason: unknown) => unhandled.push(reason);
	const onException = (error: unknown) => uncaught.push(error);
	process.on("unhandledRejection", onRejection);
	process.on("uncaughtException", onException);
	try {
		const result = await work();
		await new Promise((resolve) => setTimeout(resolve, 50));
		return { result, unhandled, uncaught };
	} finally {
		process.off("unhandledRejection", onRejection);
		process.off("uncaughtException", onException);
	}
}
