import type { DetailsAction, NoteRecords } from "./records.js";
import { mayBeCard, shownName, shownPhone } from "./strip.js";

/*
 * Who called, and what of it was confirmed on this very call. A number that may be a card's is
 * never shown, and no other number takes its place: a true number may be hidden, never a card
 * shown.
 */

export interface Shown {
	readonly shown: string;
	readonly confirmed: boolean;
}

export interface Who {
	readonly name: Shown | null;
	readonly phone: Shown | null;
	/** A number was given and is not shown. */
	readonly phone_hidden: boolean;
	/** The number they called from: not proof of who called. */
	readonly line: string | null;
	/** Details were saved without a read-back, and no value of them is this call's to show. */
	readonly unread: boolean;
}

/** A number as it is kept: with or without its "+" and an extension. Nothing else is shown. */
const A_NUMBER = /^\+?\d[\d ().-]{2,24}(?: ext \d{1,10})?$/;
const A_LINE = /^\+[1-9]\d{6,14}$/;

const at = (time: Date | null): number =>
	time === null ? Number.NEGATIVE_INFINITY : time.getTime();

/** The last by `time`; of two at one time, the later row. */
function latest(
	rows: readonly DetailsAction[],
	time: (row: DetailsAction) => Date | null,
): DetailsAction | undefined {
	let found: DetailsAction | undefined;
	for (const row of rows)
		if (found === undefined || at(time(row)) >= at(time(found))) found = row;
	return found;
}

const lastAgreed = (rows: readonly DetailsAction[]) =>
	latest(rows, (row) => row.resolved_at);
const lastGiven = (rows: readonly DetailsAction[]) =>
	latest(rows, (row) => row.created_at);

function nameOf(rows: readonly DetailsAction[]): Shown | null {
	const named = rows.filter((row) => row.name !== undefined);
	const agreed = lastAgreed(named.filter((row) => row.committed));
	const one =
		agreed ??
		lastGiven(named.filter((r) => !r.committed && !r.rejected_by_caller));
	const shown = shownName(one?.name);
	return shown === null ? null : { shown, confirmed: agreed !== undefined };
}

/** May be a card's digits. The line's own number never is (services/card_withdrawal.ts). */
function isHidden(row: DetailsAction, { call, card }: NoteRecords): boolean {
	if (row.phone !== undefined && row.phone === call.from_e164) return false;
	if (row.phone_withdrawn || row.phone === undefined || mayBeCard(row.phone))
		return true;
	if (!card.any && !card.undated) return false;
	const afterAll =
		row.committed &&
		!card.undated &&
		card.last_at !== null &&
		row.resolved_at !== null &&
		row.resolved_at > card.last_at;
	return !afterAll;
}

function phoneOf(records: NoteRecords): Pick<Who, "phone" | "phone_hidden"> {
	const rows = records.details.filter(
		(row) => row.phone !== undefined || row.phone_withdrawn,
	);
	const agreed = lastAgreed(rows.filter((row) => row.committed));
	const open = rows.filter((r) => !r.committed && !r.rejected_by_caller);
	const one = agreed ?? lastGiven(open);
	if (one === undefined) return { phone: null, phone_hidden: false };
	// With none agreed to, a later number does not take the place of one that is hidden.
	const judged = agreed === undefined ? open : [agreed];
	if (judged.some((row) => isHidden(row, records)))
		return { phone: null, phone_hidden: true };
	const stored = one.phone ?? "";
	return {
		phone: A_NUMBER.test(stored)
			? { shown: shownPhone(stored), confirmed: agreed !== undefined }
			: null,
		phone_hidden: false,
	};
}

export function whoOf(records: NoteRecords): Who {
	const name = nameOf(records.details);
	const { phone, phone_hidden } = phoneOf(records);
	const line = records.call.from_e164;
	return {
		name,
		phone,
		phone_hidden,
		line: line !== null && A_LINE.test(line) ? shownPhone(line) : null,
		unread:
			name === null &&
			phone === null &&
			!phone_hidden &&
			records.unverified_fields.length > 0,
	};
}
