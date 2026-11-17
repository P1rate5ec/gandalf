import type { DatabaseLimits } from "../config/env.js";
import {
	type DatabaseUnavailableReason,
	printableClass,
	printableCode,
} from "./errors.js";

/**
 * CORE-9 / SEC-1, D-031: the state one database handle shares between its pool and its
 * clients: closed or not, health (DB-5), the limits in force, the profile, and the log sink.
 */

export type DatabaseHealthReason =
	| "unverified"
	| "closed"
	| DatabaseUnavailableReason;

export type DatabaseHealth =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: DatabaseHealthReason };

/**
 * Which limits a handle's connections run under (DR-7). "turn" (the default): the per-turn
 * statement timeout and read deadline, for everything a caller can be waiting on. "batch":
 * the maintenance timeout and its longer read deadline on every connection, for offline
 * commands (retention:purge, seed, contact:delete, db:grant-runtime).
 */
export type DatabaseProfile = "turn" | "batch";

/** A pino-compatible sink. Fields are the event, a reason, an error class and a plain code; never a message, a host, SQL or a parameter. */
export interface DatabaseLogger {
	warn(fields: Readonly<Record<string, string>>, message: string): void;
}

/** One JSON line on stderr: used when the caller gives no logger. */
export const STDERR_LOGGER: DatabaseLogger = {
	warn: (fields, message) => {
		process.stderr.write(
			`${JSON.stringify({ level: "warn", ...fields, msg: message })}\n`,
		);
	},
};

const HEALTHY: DatabaseHealth = Object.freeze({ ok: true });

export class ClientState {
	#closed = false;
	#health: DatabaseHealth = { ok: false, reason: "unverified" };
	readonly limits: DatabaseLimits;
	readonly logger: DatabaseLogger;
	readonly profile: DatabaseProfile;
	constructor(
		limits: DatabaseLimits,
		logger: DatabaseLogger,
		profile: DatabaseProfile = "turn",
	) {
		this.limits = limits;
		this.logger = logger;
		this.profile = profile;
	}
	get closed(): boolean {
		return this.#closed;
	}
	/** The `statement_timeout` every new connection starts with. */
	get sessionStatementTimeoutMs(): number {
		return this.profile === "batch"
			? this.limits.maintenanceTimeoutMs
			: this.limits.statementTimeoutMs;
	}
	/** The per-turn read deadline, or the longer one of a maintenance session or the batch profile. */
	readDeadlineMs(maintenance: boolean): number {
		const grace = this.limits.readDeadlineMs - this.limits.statementTimeoutMs;
		return maintenance || this.profile === "batch"
			? this.limits.maintenanceTimeoutMs + grace
			: this.limits.readDeadlineMs;
	}
	health(): DatabaseHealth {
		return this.#closed ? { ok: false, reason: "closed" } : this.#health;
	}
	/** DB-5: only a query that actually succeeded makes the client healthy. */
	succeeded(): void {
		if (!this.#closed) this.#health = HEALTHY;
	}
	failed(reason: DatabaseUnavailableReason): void {
		if (!this.#closed) this.#health = { ok: false, reason };
	}
	close(): void {
		this.#closed = true;
	}
	/** One log line: the event, a reason, the error's class and a plain code (the driver's, when given). */
	report(event: string, reason: string, error?: unknown, code?: string): void {
		const plain =
			printableCode(code) ??
			printableCode((error as { code?: unknown } | null | undefined)?.code);
		try {
			this.logger.warn(
				{
					event,
					reason,
					error_class: error === undefined ? "none" : printableClass(error),
					code: plain ?? "none",
				},
				"database",
			);
		} catch {
			// A failing log sink must not turn a handled failure into a crash.
		}
	}
}

/** Sessions checked out for maintenance (the start-up migration): the longer read deadline. */
export const MAINTENANCE_SESSIONS = new WeakSet<object>();
