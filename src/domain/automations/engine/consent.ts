import type { CONSENT_BASES } from "../schema.js";
import {
	field,
	isRecord,
	parseInstant,
	readList,
	safeId,
	text,
} from "./read.js";

/*
 * Which consent record covers one send (spec E-04, E-18; registry `consent.basis`).
 * A stronger purpose covers a weaker one, never the reverse: a marketing record covers a
 * service message, a service record never covers a marketing send. A record covers only
 * its own contact, address and channel. A decline of a purpose defeats the given records
 * of that purpose and of every stronger one recorded at or before it (ruling S2): a
 * decline whose date cannot be read, or lies in the future, defeats them all. A given
 * record counts only with a safe id (ruling R1); a decline needs none. Malformed input of
 * any kind is no consent.
 */

export const CONSENT_PURPOSES = Object.freeze([
	"transactional",
	"service",
	"marketing",
] as const);
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

type Basis = (typeof CONSENT_BASES)[number];

const BY_BASIS: Partial<Record<Basis, readonly ConsentPurpose[]>> = {
	transactional_reply: Object.freeze(["transactional", "service", "marketing"]),
	service_message: Object.freeze(["service", "marketing"]),
	marketing: Object.freeze(["marketing"]),
};
/** Null prototype and frozen: only these three bases are keys. */
const ACCEPTED: Readonly<Partial<Record<Basis, readonly ConsentPurpose[]>>> =
	Object.freeze(Object.assign(Object.create(null), BY_BASIS));
const NO_PURPOSES: readonly ConsentPurpose[] = Object.freeze([]);
/** Weakest first: a purpose's strength is its index in CONSENT_PURPOSES. */
const STRENGTH: ReadonlyMap<string, number> = new Map(
	CONSENT_PURPOSES.map((purpose, index) => [purpose, index]),
);

export interface ConsentResult {
	satisfied: boolean;
	record_id: string | null;
}

const none = (): ConsentResult => ({ satisfied: false, record_id: null });

/** The record purposes that satisfy a basis; [] for a basis no customer record satisfies. */
export function purposesFor(basis: unknown): readonly ConsentPurpose[] {
	return typeof basis === "string" && Object.hasOwn(ACCEPTED, basis)
		? (ACCEPTED[basis as Basis] ?? NO_PURPOSES)
		: NO_PURPOSES;
}

interface Given {
	id: string;
	strength: number;
	recorded_at: number;
}

interface Send {
	contact_id: string;
	address: string;
	channel: string;
	now: number;
	/** Only records recorded strictly after this count (a STOP since cleared). */
	recorded_after: number;
}

function covers(record: object, send: Send): boolean {
	return (
		field(record, "contact_id") === send.contact_id &&
		field(record, "address") === send.address &&
		field(record, "channel") === send.channel
	);
}

/** A given record valid now, or undefined. */
function given(
	record: object,
	strength: number,
	send: Send,
): Given | undefined {
	const id = safeId(field(record, "id"));
	const recordedAt = parseInstant(field(record, "recorded_at"));
	const revoked = field(record, "revoked_at");
	const expires = field(record, "expires_at");
	if (id === undefined || recordedAt === undefined) return undefined;
	if (recordedAt > send.now || recordedAt <= send.recorded_after)
		return undefined;
	if (revoked !== undefined && revoked !== null) return undefined;
	if (expires !== undefined && expires !== null) {
		const expiresAt = parseInstant(expires);
		if (expiresAt === undefined || expiresAt <= send.now) return undefined;
	}
	return { id, strength, recorded_at: recordedAt };
}

/**
 * input: { basis, contact_id, address, channel, records, now, recorded_after? }.
 * The latest-recorded satisfying record wins; ties go to the earliest in the list.
 */
export function checkConsent(input: unknown): ConsentResult {
	if (!isRecord(input)) return none();
	try {
		const accepted = purposesFor(field(input, "basis"));
		const contact_id = text(field(input, "contact_id"));
		const address = text(field(input, "address"));
		const channel = text(field(input, "channel"));
		const now = parseInstant(field(input, "now"));
		const after = field(input, "recorded_after");
		const recorded_after =
			after === undefined ? Number.NEGATIVE_INFINITY : parseInstant(after);
		const records = readList(field(input, "records"));
		if (
			accepted.length === 0 ||
			contact_id === undefined ||
			address === undefined ||
			channel === undefined ||
			now === undefined ||
			recorded_after === undefined ||
			records === undefined
		)
			return none();
		const send: Send = { contact_id, address, channel, now, recorded_after };
		/* The latest decline per strength; a decline also covers every stronger purpose. */
		const declinedUntil = CONSENT_PURPOSES.map(() => Number.NEGATIVE_INFINITY);
		const candidates: Given[] = [];
		for (const record of records) {
			if (!isRecord(record) || !covers(record, send)) continue;
			const purpose = field(record, "purpose");
			const status = field(record, "status");
			const strength =
				typeof purpose === "string" ? STRENGTH.get(purpose) : undefined;
			if (strength === undefined) continue;
			if (status === "declined") {
				const at = parseInstant(field(record, "recorded_at"));
				const until =
					at === undefined || at > now ? Number.POSITIVE_INFINITY : at;
				declinedUntil[strength] = Math.max(
					until,
					declinedUntil[strength] ?? until,
				);
			} else if (
				status === "given" &&
				(accepted as readonly string[]).includes(purpose as string)
			) {
				const found = given(record, strength, send);
				if (found !== undefined) candidates.push(found);
			}
		}
		let best: Given | undefined;
		for (const c of candidates) {
			const declined = Math.max(...declinedUntil.slice(0, c.strength + 1));
			if (declined >= c.recorded_at) continue;
			if (best === undefined || c.recorded_at > best.recorded_at) best = c;
		}
		return best === undefined
			? none()
			: { satisfied: true, record_id: best.id };
	} catch {
		return none();
	}
}
