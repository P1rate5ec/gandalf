import { field, isRecord, readList } from "./read.js";

/*
 * The claim-time planner's readers of untrusted plain data (contract C2 to C5). Split
 * from claim_facts.ts so that every part of the planner can share them without a cycle.
 * Pure; nothing here throws.
 *
 * Every record the planner looks into is first copied (`snapshot`): each own data
 * property is read once, an accessor or a proxy trap is never called twice, and what the
 * planner checked is the very object the engine is then handed. A record that cannot be
 * copied is handed on as it is, untouched, for the engine's own strict reading to refuse
 * (or, for the owner alert, to pass over where the engine never reads it).
 */

/** A copy the planner owns: own data properties only, no prototype. */
export type Snapshot = Record<string, unknown>;

/** The own data value at `key`; undefined when absent or unreadable. For required parts only. */
export function lenientField(record: object, key: string): unknown {
	try {
		return field(record, key);
	} catch {
		return undefined;
	}
}

/**
 * A copy of a plain object's own data properties (those that are not enumerable too: the
 * engine's reads see them, so the copy must); undefined when it is not a plain object or
 * cannot be read.
 */
export function snapshot(value: unknown): Snapshot | undefined {
	if (!isRecord(value)) return undefined;
	try {
		const copy: Snapshot = Object.create(null);
		for (const key of Object.getOwnPropertyNames(value))
			copy[key] = field(value, key);
		return copy;
	} catch {
		return undefined;
	}
}

/** The items of a real list; undefined when it is not one or cannot be read. */
export function listOf(value: unknown): unknown[] | undefined {
	try {
		return readList(value);
	} catch {
		return undefined;
	}
}
