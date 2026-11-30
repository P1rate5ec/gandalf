/*
 * D-134 (2): text the agent read from the owner's private data in this task, and phone numbers
 * and emails stored for a contact, are never typed into a page or app under the task's one yes.
 * This module holds what the task read and decides whether typed text matches it. Pure: the
 * registry keeps the record per task and hands in the stored contact values.
 *
 * Matching is on a normal form: compatibility-decomposed, marks dropped, lower case, letters and
 * digits only (so case, spacing, punctuation and accents never hide a value). A private value
 * matches typed text when they share a run of FRAGMENT normal characters, or, for a value shorter
 * than that (SHORT_MIN or more), when the typed text holds the whole value. The typed text is
 * judged with the last FRAGMENT - 1 normal characters typed before it in the same place, so a
 * value split across acts is caught before its second half is typed; only runs that reach into
 * the new text count, so a value the owner approved earlier does not ask again for what follows.
 * A run the owner's own request holds is his to have typed, and never counts.
 */

/** The shortest run of normal characters that counts as a piece of a private value. */
export const FRAGMENT = 6;
/** A value shorter than FRAGMENT counts whole from this many normal characters. */
export const SHORT_MIN = 3;
/** The most normal characters a task's record holds; past it, every typed text is asked. */
export const MAX_RECORD_CHARS = 2_000_000;
/** The words added to an exact ask for typed private text. */
export const PRIVATE_WORDS =
	"it types text that matches the owner's private data";

/** The normal form typed text and private values are compared in. */
export function normal(text: string): string {
	return text
		.normalize("NFKD")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "");
}

/** A phone number or email stored for a contact. */
export const CONTACT_SOURCE = "contact_phone_or_email";

/**
 * The values of a piece of read text: each line, and what follows a short "label: " on it.
 * Code-written labels ("name: ", "notes: ") would otherwise hide a short value inside its line.
 */
function valuesOf(text: string): string[] {
	const values: string[] = [];
	for (const line of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
		values.push(line);
		const labelled = /^[^:\n]{1,40}:\s+(.+)$/.exec(line);
		if (labelled?.[1] !== undefined) values.push(labelled[1]);
	}
	return values;
}

/** The private values of one email: its local part, then up to FRAGMENT - 1 of its domain. */
function emailValue(email: string): string | undefined {
	const at = email.lastIndexOf("@");
	const local = normal(at < 0 ? email : email.slice(0, at));
	if (local === "") return undefined;
	// A run wholly inside a shared domain (gmail.com) says nothing about the person.
	return `${local}${normal(at < 0 ? "" : email.slice(at + 1)).slice(0, FRAGMENT - 1)}`;
}

/** The stored contacts' phone numbers and emails as private values. */
export function contactValues(rows: {
	readonly phones: readonly string[];
	readonly emails: readonly string[];
}): Map<string, string> {
	const values = new Map<string, string>();
	for (const phone of rows.phones) {
		const value = normal(phone);
		if (value.length >= SHORT_MIN) values.set(value, CONTACT_SOURCE);
	}
	for (const email of rows.emails) {
		const value = emailValue(email);
		if (value !== undefined && value.length >= SHORT_MIN)
			values.set(value, CONTACT_SOURCE);
	}
	return values;
}

/**
 * What one task read: every private value by its normal form, with where it came from (the tool
 * and the source it named, words code wrote). `unknown` says the record is not whole (a stored
 * result was cut, a read could not be stored, the record is full): every typed text is asked.
 */
export class PrivateReads {
	readonly #values = new Map<string, string>();
	#chars = 0;
	#unknown: string | undefined;
	/** The owner's own request for the task, in normal form. */
	request = "";

	get unknown(): string | undefined {
		return this.#unknown;
	}

	markUnknown(why: string): void {
		this.#unknown ??= why;
	}

	/** Adds one piece of text the task read. */
	add(source: string, text: string): void {
		if (typeof text !== "string") {
			this.markUnknown("unreadable");
			return;
		}
		for (const raw of valuesOf(text)) {
			const value = normal(raw);
			if (value.length < SHORT_MIN || this.#values.has(value)) continue;
			if (this.#chars + value.length > MAX_RECORD_CHARS) {
				this.markUnknown("full");
				return;
			}
			this.#chars += value.length;
			this.#values.set(value, source);
		}
	}

	/**
	 * Adds a tool result's outside text, as the registry returned it or as a step stored it. A
	 * result whose outside text cannot be read (a stored step that was cut) makes the record
	 * unknown. Screen text from the agent's own browser is a public page, not the owner's data.
	 */
	addResult(tool: string, result: unknown, browser: boolean): void {
		if (result === null || typeof result !== "object") return;
		const { untrusted, cut } = result as { untrusted?: unknown; cut?: unknown };
		if (cut !== undefined) {
			this.markUnknown("cut");
			return;
		}
		if (untrusted === undefined) return;
		if (!Array.isArray(untrusted)) {
			this.markUnknown("unreadable");
			return;
		}
		for (const item of untrusted) {
			const { source, text } = (item ?? {}) as {
				source?: unknown;
				text?: unknown;
			};
			if (typeof source !== "string" || typeof text !== "string") {
				this.markUnknown("unreadable");
				continue;
			}
			if (browser && source === "screen") continue;
			this.add(`${tool}, ${source}`.slice(0, 120), text);
		}
	}

	values(): ReadonlyMap<string, string> {
		return this.#values;
	}
}

/**
 * Where the newly typed text matches a private value, or undefined. `window` is the normal form
 * of the text typed just before in the same place (at most FRAGMENT - 1 characters) followed by
 * the new text's; `from` is where the new text starts in it. Only a match that reaches into the
 * new text counts, and a run the owner's request holds does not.
 */
export function findPrivate(
	window: string,
	from: number,
	request: string,
	sets: readonly ReadonlyMap<string, string>[],
): string | undefined {
	if (window.length <= from) return undefined;
	const grams = new Set<string>();
	for (
		let i = Math.max(0, from - FRAGMENT + 1);
		i + FRAGMENT <= window.length;
		i++
	) {
		const gram = window.slice(i, i + FRAGMENT);
		if (!request.includes(gram)) grams.add(gram);
	}
	for (const values of sets)
		for (const [value, source] of values) {
			if (value.length >= FRAGMENT) {
				if (grams.size === 0) continue;
				for (let j = 0; j + FRAGMENT <= value.length; j++)
					if (grams.has(value.slice(j, j + FRAGMENT))) return source;
				continue;
			}
			// Found from here on, it reaches into the new text.
			if (
				!request.includes(value) &&
				window.indexOf(value, Math.max(0, from - value.length + 1)) >= 0
			)
				return source;
		}
	return undefined;
}
