// Contract section "field" (lane field, D-168): the owner's job notes, and the replay key the phone
// sends with a safe action so that sending it again (from the offline queue, or after a timeout)
// never does it twice. Money, approvals and anything behind Face ID never carry one: they are never
// queued.

/** One of the owner's own notes on a job (`GET /jobs/:id/notes`). Never shown to a customer. */
export type JobNote = { id: string; job_id: string; text: string; source: "typed" | "voice"; at: string };

/** Where the words of a note came from: typed, or heard by the computer and then confirmed. */
export type NoteSource = JobNote["source"];

/** `POST /jobs/:id/notes`: ids and the time, never the words. */
export type JobNoteAdded = { note_id: string; job_id: string; at: string };

/** The longest note the computer keeps. */
export const JOB_NOTE_MAX = 2000;

/** Sent as the `Idempotency-Key` header: 16 to 64 letters, digits, `-` or `_`. */
export type Replay = { key?: string };

export const REPLAY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export interface FieldApi {
	jobNotes(jobId: string): Promise<{ notes: JobNote[] }>;
	addJobNote(jobId: string, text: string, source: NoteSource, opts?: Replay): Promise<JobNoteAdded>;
}
