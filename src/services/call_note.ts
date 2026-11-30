import { type CallNote, callNoteOf } from "../domain/call_note/note.js";
import { readNoteRecords } from "./call_note_records.js";
import type { ServiceDeps } from "./deps.js";

/*
 * F-01: the note of a call, built when it is asked for, from that call's own records. It writes
 * nothing, nothing of it is stored, and no model is asked. Throws when the records cannot be read.
 */

/** Undefined: no such call. */
export async function buildCallNote(
	deps: ServiceDeps,
	call_id: string,
): Promise<CallNote | undefined> {
	const records = await readNoteRecords(deps, call_id);
	return records === undefined ? undefined : callNoteOf(records);
}
