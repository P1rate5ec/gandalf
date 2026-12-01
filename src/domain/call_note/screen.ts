import { isCardShaped } from "../safety/card_brands.js";
import { screenItems } from "../safety/card_windows.js";
import {
	cardNormalForm,
	normalizeSpokenText,
} from "../safety/normalize_text.js";

/*
 * Rule G of RD-2 (D-132, D-133; spec section 3): the caller's fields a note shows are screened
 * as one run, in print order, with the one rule set (card_windows.ts): the name, the products,
 * the number given with its extension, and the caller ID, each as printed. System-written text
 * (bookings, counts, fixed words, configured services) is never read. Fields are hidden in this
 * order until the shown fields hold no masked digit:
 *   1. every free-text field (name, product) that holds a masked digit;
 *   2. a number's extension, when the number with it holds a window by itself; the whole number
 *      when a card-shaped window starts at its first printed digit (D-116);
 *   3. a number that holds a window by itself; when the numbers hold one only together, the one
 *      kept is the confirmed call-back, then the caller ID, then a number not confirmed (R2-3).
 * Every surface shown with the note (its text, its page, the call page's "Called from", the Who
 * card) takes these decisions (R2-2).
 */

export type NumberShowing = "whole" | "without_extension" | "none";

export interface NoteFields {
	/** The name as it would be shown; null when there is none to show. */
	readonly name: string | null;
	/** Each product's name as it would be shown; null when it is not shown anyway. */
	readonly products: readonly (string | null)[];
	/** The number given, as printed, with and without its extension. */
	readonly phone: {
		readonly printed: string;
		readonly base: string;
		readonly confirmed: boolean;
	} | null;
	/** The caller ID as printed. */
	readonly line: string | null;
}

export interface Hidden {
	readonly name: boolean;
	readonly products: readonly boolean[];
	readonly phone: NumberShowing;
	readonly line: boolean;
	/** Rule G hid a whole number (given, not confirmed, or the caller ID): the safety line. */
	readonly removed: boolean;
}

export function nothingHidden(fields: NoteFields): Hidden {
	return {
		name: false,
		products: fields.products.map(() => false),
		phone: "whole",
		line: false,
		removed: false,
	};
}

type Field =
	| { readonly kind: "name"; readonly text: string }
	| { readonly kind: "product"; readonly index: number; readonly text: string }
	| { readonly kind: "phone"; readonly text: string }
	| { readonly kind: "line"; readonly text: string };

function shownFields(fields: NoteFields, hidden: Hidden): Field[] {
	const out: Field[] = [];
	if (fields.name !== null && !hidden.name)
		out.push({ kind: "name", text: fields.name });
	fields.products.forEach((text, index) => {
		if (text !== null && hidden.products[index] !== true)
			out.push({ kind: "product", index, text });
	});
	if (fields.phone !== null && hidden.phone !== "none")
		out.push({
			kind: "phone",
			text: hidden.phone === "whole" ? fields.phone.printed : fields.phone.base,
		});
	if (fields.line !== null && !hidden.line)
		out.push({ kind: "line", text: fields.line });
	return out;
}

/** Which of the fields hold a masked digit when screened together, in print order. */
function maskedOf(fields: readonly Field[]): boolean[] {
	// D-137: the card checks' normal form (digitNormalForm first); a field with none is masked.
	const forms = fields.map((field) => cardNormalForm(field.text));
	const screen = screenItems(
		forms.map((form) => ({
			text: form.ok ? form.text : "",
			kind: "field" as const,
		})),
		{ second_join: false },
	);
	return forms.map(
		(form, index) => !form.ok || (screen.items[index]?.spans.length ?? 0) > 0,
	);
}

const holdsWindowAlone = (text: string): boolean =>
	maskedOf([{ kind: "phone", text }])[0] === true;

/** A card-shaped window starts at the number's first printed digit (D-116). */
function cardFromFirstDigit(printed: string): boolean {
	const digits = normalizeSpokenText(printed).replace(/\D/g, "");
	for (let end = 13; end <= Math.min(19, digits.length); end++)
		if (isCardShaped(digits.slice(0, end))) return true;
	return false;
}

/** Rule G: what to hide of `fields` (starting from `start`) so that the rest holds no masked digit. */
export function screenNoteFields(
	fields: NoteFields,
	start: Hidden = nothingHidden(fields),
): Hidden {
	let hidden = start;
	// Each pass hides at least one more field, so this ends.
	for (;;) {
		const shown = shownFields(fields, hidden);
		const masked = maskedOf(shown);
		if (!masked.some(Boolean)) return hidden;
		// G1: the free text that holds a masked digit.
		const words = shown.filter(
			(field, index) =>
				masked[index] === true &&
				(field.kind === "name" || field.kind === "product"),
		);
		if (words.length > 0) {
			hidden = {
				...hidden,
				name: hidden.name || words.some((field) => field.kind === "name"),
				products: hidden.products.map(
					(off, index) =>
						off ||
						words.some(
							(field) => field.kind === "product" && field.index === index,
						),
				),
			};
			continue;
		}
		// G2: the extension, or the whole number when a card starts at its first digit.
		const phone = fields.phone;
		if (
			phone !== null &&
			hidden.phone === "whole" &&
			phone.printed !== phone.base &&
			holdsWindowAlone(phone.printed)
		) {
			const whole = cardFromFirstDigit(phone.printed);
			hidden = {
				...hidden,
				phone: whole ? "none" : "without_extension",
				removed: hidden.removed || whole,
			};
			continue;
		}
		// G3: a number that holds a window by itself; else the one least worth keeping.
		const numbers = shown.filter(
			(field) => field.kind === "phone" || field.kind === "line",
		);
		const alone = numbers.filter((field) => holdsWindowAlone(field.text));
		const drop = new Set(alone.map((field) => field.kind));
		if (drop.size === 0) {
			const phoneShown = numbers.some((field) => field.kind === "phone");
			const lineShown = numbers.some((field) => field.kind === "line");
			if (phoneShown && phone !== null && !phone.confirmed) drop.add("phone");
			else if (lineShown) drop.add("line");
			else if (phoneShown) drop.add("phone");
		}
		// Nothing of the caller's is left to hide: what is left is fixed words.
		if (drop.size === 0) return hidden;
		hidden = {
			...hidden,
			phone: drop.has("phone") ? "none" : hidden.phone,
			line: hidden.line || drop.has("line"),
			removed: true,
		};
	}
}
