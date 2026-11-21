import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Clock } from "../adapters/clock/port.js";
import type { IdGenerator } from "../adapters/ids/port.js";
import {
	type BusinessConfig,
	type CoercionNote,
	loadBusinessConfig,
} from "../config/business.js";
import type { Database } from "../db/client.js";
import { auditEvents } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import {
	inReadCommittedTransaction,
	type ServiceDeps,
	type Tx,
} from "./deps.js";

/*
 * Wave 3, task 2a: what a command that runs calls does with the business configuration before
 * it takes its first call. Two steps, in this order:
 *
 * 1. `loadCallConfig` loads the file and decides the scheduling start-up refusal (plan review
 *    W3P-5). Until appointment types are built (K-01, task 7), a call with scheduling enabled
 *    books any slot on the caller's agreement, with no owner rule for the kind of appointment.
 *    So the command that serves real calls does not start with `scheduling.enabled: true`; a
 *    local chat is warned and starts. This step touches no database, lock or directory, so a
 *    command runs it before it opens anything (review T2A-3).
 * 2. `prepareServices` writes the coercion audit (design 5.2) once the database is open: every
 *    value the loader replaced by a stricter one is recorded when it is new or changed (T2A-7),
 *    and named (its path only) in one warning at every start. It accepts only a configuration
 *    that step 1 returned.
 *
 * The refusal is on the entrypoint, not on the brain app: the simulator, the evaluation harness
 * and the tests build their services themselves and keep running with scheduling enabled. Two
 * things hold that no other command builds the brain app: the import-boundary rule
 * `brain-app-only-from-brain-cli`, and the tests of the real entrypoints
 * (tests/integration/cli/w3_brain_start.test.ts, w3_chat_start.test.ts).
 */

/**
 * What the operator reads when the call server will not start: one sentence for what is wrong
 * and why, one for the change to make. Fixed text, no value from the file. It names the shipped
 * file because both commands that come through here load that file.
 */
export const SCHEDULING_NOT_READY_LINE =
	"The business configuration sets scheduling.enabled to true, but the call server must not take bookings yet: appointment types are not built, so a real call would book any appointment without the owner's rule for it. Set scheduling.enabled to false in config/business/business.yaml.";

/** Thrown before anything is opened or written. Its message is the fixed line and nothing else. */
export class SchedulingNotReady extends Error {
	constructor() {
		super(SCHEDULING_NOT_READY_LINE);
		this.name = "SchedulingNotReady";
	}
}

export interface LoadCallConfigInput {
	readonly config_path: string;
	/** True only for the command that answers real callers (`pnpm brain`). */
	readonly serves_real_calls: boolean;
	/** Receives each warning as one line of fixed text, with no line break. */
	readonly warn: (line: string) => void;
	/** Reads the configuration; `loadBusinessConfig` unless a test gives another. */
	readonly load?: (path: string) => BusinessConfig;
}

/** The configurations `loadCallConfig` returned; `prepareServices` takes no other. */
const checked = new WeakSet<BusinessConfig>();

/**
 * Loads the business configuration of a command that runs calls, and refuses first: with
 * scheduling enabled it throws `SchedulingNotReady` when the command serves real calls (nothing
 * was warned) and warns with the same line when it does not. A configuration that cannot be read
 * or is not valid throws the loader's `ConfigError`. Synchronous; no database, no file written.
 */
export function loadCallConfig(input: LoadCallConfigInput): BusinessConfig {
	const config = (input.load ?? loadBusinessConfig)(input.config_path);
	if (config.scheduling.enabled) {
		if (input.serves_real_calls) throw new SchedulingNotReady();
		input.warn(SCHEDULING_NOT_READY_LINE);
	}
	checked.add(config);
	return config;
}

const COERCED_ACTION = "config_value_coerced";

/**
 * Every word a note's `from` or `to` may put in the audit trail (review T2A-4). A closed list,
 * not a pattern: a pasted key or a phone number can look like a keyword. A task that adds a
 * coercion adds its setting's keywords here, as a reviewed change.
 */
export const COERCION_KEYWORDS: ReadonlySet<string> = new Set([
	"true",
	"false",
	"unset",
	"unreadable",
	"caller_id_match",
	"owner_task_only",
]);
/** What is recorded in place of a raw value that is not a keyword: the value itself never is. */
const UNREADABLE = "unreadable";
/** A setting's dotted path as the loader writes it: lower_snake_case keys and list indexes. */
const SETTING_PATH = /^[a-z][a-z0-9_]{0,39}(\.[a-z0-9_]{1,40}){0,7}$/;

const isKeyword = (value: unknown): value is string =>
	typeof value === "string" && COERCION_KEYWORDS.has(value);

/**
 * A note that may not be written to the audit trail. The message names the note by its place in
 * the list and the field, and nothing of the note: its text is what must not be printed.
 */
export class CoercionNoteRefused extends Error {
	constructor(index: number, field: "path" | "to", expected: string) {
		super(
			`auditConfigCoercions: note ${index} has a \`${field}\` that is not ${expected}`,
		);
		this.name = "CoercionNoteRefused";
	}
}

/**
 * What a note becomes in the audit trail. `from` is what the file held, so it is somebody's
 * text: anything but a keyword is recorded as `unreadable`. `path` and `to` are written by the
 * loader's own code: one that is not a setting path or a keyword is a fault in the loader, and
 * the start stops (fail closed) instead of recording it.
 */
function auditableNote(note: CoercionNote, index: number): CoercionNote {
	const { path, from, to } = note as { [K in keyof CoercionNote]: unknown };
	if (typeof path !== "string" || !SETTING_PATH.test(path))
		throw new CoercionNoteRefused(index, "path", "a setting's dotted path");
	if (!isKeyword(to))
		throw new CoercionNoteRefused(index, "to", "a keyword of the loader");
	return { path, from: isKeyword(from) ? from : UNREADABLE, to };
}

/** The one warning for coerced values: the settings' paths, never a value. */
function coercionWarning(paths: readonly string[]): string {
	return `The business configuration has settings that were replaced by a stricter value (each is in the audit trail as ${COERCED_ACTION}): ${paths.join(", ")}.`;
}

/**
 * The one advisory lock every start takes before it reads the coercion rows ("NCOE"; key 1).
 * Transaction-scoped: released at commit or rollback. Two starts on one database, in any two
 * processes, serialize here, so the second reads the first one's committed rows (read committed:
 * each statement takes a new snapshot) and writes nothing it already wrote (T2A-7, ruling 3).
 * The transaction is read committed whatever the database's default (review T3-7): under
 * repeatable read the lock call itself would take the snapshot before it waits.
 */
const COERCION_LOCK_NAMESPACE = 0x4e43_4f45;
const COERCION_LOCK_KEY = 1;

/** The `data` of the newest `config_value_coerced` row of `path` (system, no call), if any. */
async function newestRecorded(tx: Tx, path: string): Promise<unknown> {
	const [row] = await tx
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.action, COERCED_ACTION),
				isNull(auditEvents.callId),
				sql`${auditEvents.data}->>'path' = ${path}`,
			),
		)
		.orderBy(desc(auditEvents.id))
		.limit(1);
	return row?.data;
}

/**
 * T2A-7: a note is already on record when the newest row of its path holds the same `from` and
 * `to`. A `from` recorded as `unreadable` is never "the same": what was typed is not kept, so
 * nobody can tell that it did not change, and it is recorded at every start.
 */
function alreadyRecorded(note: CoercionNote, newest: unknown): boolean {
	if (note.from === UNREADABLE) return false;
	if (newest === null || typeof newest !== "object") return false;
	const { from, to } = newest as { from?: unknown; to?: unknown };
	return from === note.from && to === note.to;
}

/**
 * Writes a `config_value_coerced` audit row (the system as the actor, no call, the auditable note
 * as the data) for each note of `deps.config.coerced` that is not already on record (see
 * `alreadyRecorded`). Every note is checked before the first row is read or written. The reads
 * and the rows are one transaction, after the advisory lock: all of the rows or none.
 * Returns every auditable note (what the warning names) and those written.
 */
async function auditNotes(deps: ServiceDeps): Promise<{
	notes: readonly CoercionNote[];
	written: readonly CoercionNote[];
}> {
	const notes = deps.config.coerced.map(auditableNote);
	if (notes.length === 0) return { notes, written: [] };
	const at = deps.clock.now();
	const written = await inReadCommittedTransaction(deps, async (tx) => {
		// Taken BEFORE the first read: a read made before it would let two starts both see no row.
		await tx.execute(
			sql`select pg_advisory_xact_lock(${COERCION_LOCK_NAMESPACE}::int4, ${COERCION_LOCK_KEY}::int4)`,
		);
		const rows: CoercionNote[] = [];
		for (const note of notes) {
			if (alreadyRecorded(note, await newestRecorded(tx, note.path))) continue;
			await recordAudit(tx, {
				actor_type: "system",
				action: COERCED_ACTION,
				call_id: null,
				data: { ...note },
				at,
			});
			rows.push(note);
		}
		return rows;
	});
	return { notes, written };
}

/** Audits the coerced values of `deps.config` (see `auditNotes`); returns how many rows it wrote. */
export async function auditConfigCoercions(deps: ServiceDeps): Promise<number> {
	return (await auditNotes(deps)).written.length;
}

export interface PrepareServicesInput {
	readonly db: Database;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	/** The configuration `loadCallConfig` returned for this start, the same object. */
	readonly config: BusinessConfig;
	/** Receives the coercion warning as one line of fixed text and setting paths. */
	readonly warn: (line: string) => void;
}

/**
 * Builds the services of a command that runs calls, once its database is open. Refuses a
 * configuration that did not come from `loadCallConfig` (a start that skipped the check). Then
 * it audits the coerced values, and warns once with their paths when there are any.
 */
export async function prepareServices(
	input: PrepareServicesInput,
): Promise<ServiceDeps> {
	if (!checked.has(input.config))
		throw new Error(
			"prepareServices: the configuration was not checked by loadCallConfig",
		);
	const services: ServiceDeps = {
		db: input.db,
		clock: input.clock,
		ids: input.ids,
		config: input.config,
	};
	// The warning names every coerced setting at every start, whether or not a row was written.
	const { notes } = await auditNotes(services);
	if (notes.length > 0)
		input.warn(coercionWarning(notes.map((note) => note.path)));
	return services;
}
