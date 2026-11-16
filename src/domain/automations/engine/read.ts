/*
 * Safe reads of untrusted plain data for the follow-up engine. Every lookup is an
 * own-property lookup of a data property: a prototype is never consulted (so a key such
 * as "constructor" or "__proto__" is simply absent), and an accessor or a proxy trap
 * that throws makes the read throw `Unreadable`, which each public function turns into
 * its fail-closed answer. A getter can therefore never answer differently on a second
 * read: it is never called.
 */

export class Unreadable extends Error {}

/** The most items a list may hold; a longer one is not read (fail closed). */
export const MAX_LIST_ITEMS = 100_000;

const DAY_MS = 86_400_000;
/** ECMAScript's time range: 8.64e15 ms either side of the epoch. */
const MAX_TIME = 8.64e15;

/** A plain object: prototype Object.prototype or null, not an array. Never throws. */
export function isRecord(value: unknown): value is object {
	try {
		if (typeof value !== "object" || value === null || Array.isArray(value))
			return false;
		const proto: unknown = Object.getPrototypeOf(value);
		return proto === Object.prototype || proto === null;
	} catch {
		return false;
	}
}

/** The own data value at `key`, undefined when absent. Throws on an accessor or a trap. */
export function field(record: object, key: string): unknown {
	let descriptor: PropertyDescriptor | undefined;
	try {
		descriptor = Object.getOwnPropertyDescriptor(record, key);
	} catch {
		throw new Unreadable("unreadable property");
	}
	if (descriptor === undefined) return undefined;
	if (!Object.hasOwn(descriptor, "value"))
		throw new Unreadable("accessor property");
	return descriptor.value;
}

/** `field` of a plain object; undefined when `value` is not one. */
export function fieldOf(value: unknown, key: string): unknown {
	return isRecord(value) ? field(value, key) : undefined;
}

/**
 * The items of a real array (prototype Array.prototype) of at most MAX_LIST_ITEMS,
 * copied; undefined otherwise. Throws when an item cannot be read as data.
 */
export function readList(value: unknown): unknown[] | undefined {
	let isArray: boolean;
	try {
		isArray =
			Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
	} catch {
		return undefined;
	}
	if (!isArray) return undefined;
	const length = field(value as object, "length");
	if (
		typeof length !== "number" ||
		!Number.isSafeInteger(length) ||
		length < 0 ||
		length > MAX_LIST_ITEMS
	)
		return undefined;
	const items: unknown[] = [];
	for (let index = 0; index < length; index++)
		items.push(field(value as object, String(index)));
	return items;
}

/** A non-empty string, or undefined. */
export function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** A positive safe integer, or undefined. */
export function positiveInteger(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0
		? value
		: undefined;
}

/** Days from 1970-01-01 to a proleptic Gregorian date (month 1..12; day may overflow). */
function daysFromCivil(year: number, month: number, day: number): number {
	const y = month <= 2 ? year - 1 : year;
	const era = Math.floor(y / 400);
	const yearOfEra = y - era * 400;
	const dayOfYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + day - 1;
	const dayOfEra =
		yearOfEra * 365 +
		Math.floor(yearOfEra / 4) -
		Math.floor(yearOfEra / 100) +
		dayOfYear;
	return era * 146_097 + dayOfEra - 719_468;
}

/** Milliseconds since the epoch of a UTC wall-clock time (no two-digit-year quirk). */
export function utcMs(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second = 0,
): number {
	return (
		daysFromCivil(year, month, day) * DAY_MS +
		((hour * 60 + minute) * 60 + second) * 1000
	);
}

function daysInMonth(year: number, month: number): number {
	return daysFromCivil(year, month + 1, 1) - daysFromCivil(year, month, 1);
}

/** Linear: anchored, no nested quantifiers. */
const INSTANT =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * An ISO 8601 instant with Z or an offset, as epoch milliseconds; undefined for anything
 * else (a date without a zone, an impossible calendar date, a number, a Date object).
 */
export function parseInstant(value: unknown): number | undefined {
	if (typeof value !== "string" || value.length > 40) return undefined;
	const m = INSTANT.exec(value);
	if (m === null) return undefined;
	const [year, month, day, hour, minute] = [1, 2, 3, 4, 5].map((i) =>
		Number(m[i]),
	) as [number, number, number, number, number];
	const second = Number(m[6] ?? "0");
	const millis = Number((m[7] ?? "").padEnd(3, "0").slice(0, 3));
	const offsetHours = Number(m[9] ?? "0");
	const offsetMinutes = Number(m[10] ?? "0");
	if (
		month < 1 ||
		month > 12 ||
		day < 1 ||
		day > daysInMonth(year, month) ||
		hour > 23 ||
		minute > 59 ||
		second > 59 ||
		offsetHours > 23 ||
		offsetMinutes > 59
	)
		return undefined;
	const sign = m[8] === "-" ? -1 : 1;
	const ms =
		utcMs(year, month, day, hour, minute, second) +
		millis -
		sign * (offsetHours * 60 + offsetMinutes) * 60_000;
	return Math.abs(ms) <= MAX_TIME ? ms : undefined;
}

/** Date#toISOString() form of epoch milliseconds. */
export function iso(ms: number): string {
	return new Date(ms).toISOString();
}

/** The last instant parseInstant reads (four-digit years). */
export const LAST_INSTANT = utcMs(9999, 12, 31, 23, 59, 59) + 999;

/** A record id safe to rely on and to write to an audit (ruling R1). Linear. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The value when it is a safe id, or undefined. */
export function safeId(value: unknown): string | undefined {
	return typeof value === "string" && SAFE_ID.test(value) ? value : undefined;
}
