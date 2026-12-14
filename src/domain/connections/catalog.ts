/*
 * What each connection may be used for, and the OAuth scopes each use needs (D-157; sources in
 * docs/research/2026-12-13-connections.md). The owner picks uses; the scopes asked for are exactly
 * the union of the chosen uses' scopes, nothing more. Gmail is read and drafted, never sent through:
 * no use asks for gmail.send, and the Gmail port has no send at all.
 */

export const CONNECTIONS = [
	"gmail",
	"calendar",
	"quickbooks",
	"google_business",
] as const;
export type ConnectionName = (typeof CONNECTIONS)[number];

export const GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_COMPOSE = "https://www.googleapis.com/auth/gmail.compose";
export const CALENDAR_LIST_READONLY =
	"https://www.googleapis.com/auth/calendar.calendarlist.readonly";
export const CALENDAR_FREEBUSY =
	"https://www.googleapis.com/auth/calendar.events.freebusy";
export const CALENDAR_EVENTS_OWNED =
	"https://www.googleapis.com/auth/calendar.events.owned";
export const QUICKBOOKS_ACCOUNTING = "com.intuit.quickbooks.accounting";
/** Google Business Profile: the one scope its APIs take (reviews included); D-167. */
export const BUSINESS_MANAGE =
	"https://www.googleapis.com/auth/business.manage";

export interface UseSpec {
	readonly key: string;
	readonly title: string;
	/** One sentence for the owner: what Gandalf does with it. */
	readonly plain: string;
	readonly scopes: readonly string[];
	/** Another connection's use this one needs to do anything (checked when it runs). */
	readonly needs?: {
		readonly connection: ConnectionName;
		readonly use: string;
	};
}

export interface ConnectionSpec {
	readonly name: ConnectionName;
	readonly title: string;
	readonly vendor: "google" | "intuit";
	readonly about: string;
	readonly uses: readonly UseSpec[];
	/** What Bobby types on the computer to connect it. */
	readonly command: string;
}

export const CATALOG: Readonly<Record<ConnectionName, ConnectionSpec>> = {
	gmail: {
		name: "gmail",
		title: "Gmail",
		vendor: "google",
		about: "Your business email",
		command: "pnpm connect gmail",
		uses: [
			{
				key: "read_inquiries",
				title: "Read new inquiries",
				plain:
					"Reads new mail in the one label you pick and adds it to your inbox and leads. Nothing is changed in Gmail.",
				scopes: [GMAIL_READONLY],
			},
			{
				key: "draft_replies",
				title: "Draft replies",
				plain:
					"Puts replies and reminders you approve into your Gmail drafts. Gandalf never sends mail; you send it from Gmail.",
				scopes: [GMAIL_COMPOSE],
			},
		],
	},
	calendar: {
		name: "calendar",
		title: "Google Calendar",
		vendor: "google",
		about: "Your calendar",
		command: "pnpm connect calendar",
		uses: [
			{
				key: "busy_times",
				title: "See when you're busy",
				plain:
					"Reads only busy and free times on the calendars you pick, so callers are not booked then. Event names are not read.",
				scopes: [CALENDAR_LIST_READONLY, CALENDAR_FREEBUSY],
			},
			{
				key: "write_visits",
				title: "Add visits",
				plain:
					"Adds booked visits to the calendar you pick, each one after you approve it.",
				scopes: [CALENDAR_LIST_READONLY, CALENDAR_EVENTS_OWNED],
			},
		],
	},
	quickbooks: {
		name: "quickbooks",
		title: "QuickBooks Online",
		vendor: "intuit",
		about: "Your accounting",
		command: "pnpm connect quickbooks",
		uses: [
			{
				key: "read_invoices",
				title: "Read open invoices",
				plain:
					"Reads open invoices and balances so you can see them next to Money. Nothing is changed in QuickBooks.",
				scopes: [QUICKBOOKS_ACCOUNTING],
			},
			{
				key: "draft_reminders",
				title: "Prepare overdue reminders",
				plain:
					"Writes a reminder for each overdue invoice for your yes; an approved one goes to your Gmail drafts.",
				scopes: [QUICKBOOKS_ACCOUNTING],
				needs: { connection: "gmail", use: "draft_replies" },
			},
		],
	},
	// D-167: its own connection, not a use of Gmail or Calendar: the Business Profile may be managed
	// by another Google account, and its one scope (business.manage) is wide, so it is asked for only
	// when the owner connects this. Gandalf never replies by itself: each reply waits for his yes.
	google_business: {
		name: "google_business",
		title: "Google reviews",
		vendor: "google",
		about: "Your Google Business Profile",
		command: "pnpm connect google_business",
		uses: [
			{
				key: "read_reviews",
				title: "Read reviews",
				plain:
					"Reads your Google reviews so you see them here, writes a reply for each for you to check, and tells you about a low rating. Nothing is changed on Google.",
				scopes: [BUSINESS_MANAGE],
			},
			{
				key: "reply_reviews",
				title: "Post replies you approve",
				plain:
					"Posts a reply on Google only after you approve its exact words. Gandalf never replies by itself.",
				scopes: [BUSINESS_MANAGE],
			},
		],
	},
};

export function isConnectionName(value: string): value is ConnectionName {
	return (CONNECTIONS as readonly string[]).includes(value);
}

export function useSpec(
	name: ConnectionName,
	use: string,
): UseSpec | undefined {
	return CATALOG[name].uses.find((u) => u.key === use);
}

export type UsesProblem =
	| { readonly code: "unknown_use"; readonly use: string }
	| { readonly code: "none_chosen" }
	| { readonly code: "repeated"; readonly use: string };

/** The uses as the owner named them, checked: known, none twice, at least one. */
export function checkUses(
	name: ConnectionName,
	uses: readonly string[],
): { ok: true; uses: string[] } | { ok: false; problem: UsesProblem } {
	if (uses.length === 0) return { ok: false, problem: { code: "none_chosen" } };
	const seen = new Set<string>();
	for (const use of uses) {
		if (useSpec(name, use) === undefined)
			return { ok: false, problem: { code: "unknown_use", use } };
		if (seen.has(use)) return { ok: false, problem: { code: "repeated", use } };
		seen.add(use);
	}
	// Catalogue order, so the same choice is always stored the same way.
	return {
		ok: true,
		uses: CATALOG[name].uses.map((u) => u.key).filter((k) => seen.has(k)),
	};
}

/** Exactly the scopes these uses need, sorted, each once. */
export function scopesFor(
	name: ConnectionName,
	uses: readonly string[],
): string[] {
	const out = new Set<string>();
	for (const use of uses)
		for (const scope of useSpec(name, use)?.scopes ?? []) out.add(scope);
	return [...out].sort();
}

/** The uses whose every scope was granted (a provider may grant less than was asked). */
export function grantedUses(
	name: ConnectionName,
	granted: readonly string[],
): string[] {
	const have = new Set(granted);
	return CATALOG[name].uses
		.filter((u) => u.scopes.every((s) => have.has(s)))
		.map((u) => u.key);
}
