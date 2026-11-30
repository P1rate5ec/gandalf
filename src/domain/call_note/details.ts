import type { DetailsAction, NoteRecords } from "./records.js";
import { shownName, shownPhone } from "./strip.js";

/*
 * Who called, and what of it was confirmed on this very call, before rule G (screen.ts) judges
 * the printed fields together: the note applies what it hides. A number hidden because card
 * digits came later on the call is never shown, and no other number takes its place.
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
	/** Of that: its own digits may be a card's (rule G), not only the call's card digits. */
	readonly phone_may_be_card: boolean;
	/** Of that: rule G hid a number the caller never agreed to (its line is the page's only). */
	readonly phone_hidden_unconfirmed?: boolean;
	/** The number they called from: not proof of who called. */
	readonly line: string | null;
	/** They called from a number whose digits may be a card's: it is not shown (D-116). */
	readonly line_hidden: boolean;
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

/**
 * May be a card's digits said on the call (the line's own number is not made of them,
 * services/card_withdrawal.ts). A number whose own digits hold a window is rule G's.
 */
function isHidden(row: DetailsAction, { call, card }: NoteRecords): boolean {
	if (row.phone_withdrawn || row.phone === undefined) return true;
	if (row.phone === call.from_e164) return false;
	if (!card.any && !card.undated) return false;
	const afterAll =
		row.committed &&
		!card.undated &&
		card.last_at !== null &&
		row.resolved_at !== null &&
		row.resolved_at > card.last_at;
	return !afterAll;
}

function phoneOf(
	records: NoteRecords,
): Pick<Who, "phone" | "phone_hidden" | "phone_may_be_card"> {
	const rows = records.details.filter(
		(row) => row.phone !== undefined || row.phone_withdrawn,
	);
	const agreed = lastAgreed(rows.filter((row) => row.committed));
	const open = rows.filter((r) => !r.committed && !r.rejected_by_caller);
	const one = agreed ?? lastGiven(open);
	if (one === undefined)
		return { phone: null, phone_hidden: false, phone_may_be_card: false };
	// With none agreed to, a later number does not take the place of one that is hidden.
	const judged = agreed === undefined ? open : [agreed];
	if (judged.some((row) => isHidden(row, records)))
		return { phone: null, phone_hidden: true, phone_may_be_card: false };
	const stored = one.phone ?? "";
	return {
		phone: A_NUMBER.test(stored)
			? { shown: shownPhone(stored), confirmed: agreed !== undefined }
			: null,
		phone_hidden: false,
		phone_may_be_card: false,
	};
}

/** The same, with no number shown: each that was reads "a number not shown" (D-124 C-1). */
export function withoutNumbers(who: Who): Who {
	const given = who.phone !== null || who.phone_hidden;
	return {
		...who,
		phone: null,
		phone_hidden: given,
		phone_may_be_card: who.phone_may_be_card || who.phone !== null,
		line: null,
		line_hidden: who.line !== null || who.line_hidden,
	};
}

export function whoOf(records: NoteRecords): Who {
	const name = nameOf(records.details);
	const { phone, phone_hidden, phone_may_be_card } = phoneOf(records);
	const from = records.call.from_e164;
	const line = from !== null && A_LINE.test(from) ? from : null;
	// A caller ID is a caller's own word too (D-116): rule G screens it with the other fields.
	return {
		name,
		phone,
		phone_hidden,
		phone_may_be_card,
		line: line === null ? null : shownPhone(line),
		line_hidden: false,
		unread:
			name === null &&
			phone === null &&
			!phone_hidden &&
			records.unverified_fields.length > 0,
	};
}
