import type { IconName } from "../ui/components";

/**
 * The More tab's places, in groups. `needs` names the contract version a place requires. The
 * computer's `/healthz` answers `versions`, every contract version it serves on the same base
 * (`[1, 2]` since 2026-12-13); a place is listed only when its version is in that list. When the
 * computer can't be asked, every place is listed and an older computer answers what it lacks itself.
 */
export type MorePlace = { key: string; title: string; detail: string; icon: IconName; href: string; needs: 1 | 2 };
export type MoreGroup = { title: string; places: MorePlace[] };

export const MORE_GROUPS: MoreGroup[] = [
	{
		title: "People",
		places: [
			{ key: "live", title: "Live now", detail: "Calls and chats in progress: read along, step in", icon: "radio-outline", href: "/live", needs: 2 },
			{ key: "calls", title: "Calls", detail: "Every call, with what was said and the call note", icon: "call-outline", href: "/calls", needs: 2 },
			{ key: "contacts", title: "Contacts", detail: "Find anyone, edit names and notes, message them", icon: "people-outline", href: "/contacts", needs: 2 },
			{ key: "leads", title: "Leads", detail: "People who asked for work or a product", icon: "person-add-outline", href: "/leads", needs: 2 },
			{ key: "reviews", title: "Google reviews", detail: "What customers wrote; replies wait for your yes", icon: "star-outline", href: "/reviews", needs: 2 },
		],
	},
	{
		title: "Work",
		places: [
			{ key: "jobs", title: "Jobs", detail: "Every job, with estimates, invoices and photos", icon: "hammer-outline", href: "/jobs", needs: 1 },
			{ key: "visits", title: "Visits", detail: "Booked visits, coming up and past", icon: "calendar-outline", href: "/appointments", needs: 2 },
			{ key: "tasks", title: "Tasks", detail: "Callbacks and to-dos; close them when done", icon: "list-outline", href: "/tasks", needs: 2 },
		],
	},
	{
		title: "Money",
		places: [
			{ key: "money", title: "Money", detail: "What you're owed, what's late", icon: "cash-outline", href: "/money", needs: 1 },
			{ key: "invoices", title: "Invoices", detail: "Issue, record payments, void, dispute", icon: "receipt-outline", href: "/invoices", needs: 2 },
			{ key: "estimates", title: "Estimates", detail: "Approve, send, mark accepted or declined", icon: "document-text-outline", href: "/estimates", needs: 2 },
			{
				key: "reports",
				title: "Reports",
				detail: "Calls, leads, estimates and money by week or month; your weekly brief",
				icon: "bar-chart-outline",
				href: "/reports",
				needs: 2,
			},
			{
				key: "usage",
				title: "Usage",
				detail: "This month's calls, messages and model use; how close the call limits are",
				icon: "speedometer-outline",
				href: "/usage",
				needs: 2,
			},
		],
	},
	{
		title: "Stock",
		places: [
			{ key: "stock", title: "Stock", detail: "Items you're reselling", icon: "cube-outline", href: "/stock", needs: 1 },
			{ key: "intake", title: "Add stock by photo", detail: "Take a photo, say what it is", icon: "camera-outline", href: "/stock/intake", needs: 2 },
			{ key: "requests", title: "Buyer requests", detail: "Holds and purchases waiting for you", icon: "pricetags-outline", href: "/stock/requests", needs: 2 },
		],
	},
	{
		title: "Gandalf",
		places: [
			{ key: "setup", title: "Setup", detail: "Your website's facts, a practice call, what is left to do", icon: "checkbox-outline", href: "/setup", needs: 2 },
			{
				key: "unanswered",
				title: "Unanswered questions",
				detail: "What callers asked that Gandalf couldn't answer",
				icon: "help-circle-outline",
				href: "/unanswered",
				needs: 2,
			},
			{ key: "alerts", title: "Alerts", detail: "Urgent calls flagged for you", icon: "notifications-outline", href: "/alerts", needs: 2 },
			{ key: "style", title: "Your writing style", detail: "Drafts to customers that sound like you", icon: "create-outline", href: "/style", needs: 2 },
			{
				key: "routines",
				title: "Routines",
				detail: "Say it once, like every Monday at 8; it's done on schedule",
				icon: "alarm-outline",
				href: "/routines",
				needs: 2,
			},
			{
				key: "connections",
				title: "Connections",
				detail: "Gmail, Calendar, QuickBooks, Google reviews: on, off, what each may see",
				icon: "link-outline",
				href: "/connections",
				needs: 2,
			},
			{
				key: "text-back",
				title: "Missed-call text-back",
				detail: "A text when a call is missed: words, on, off, ask first",
				icon: "chatbubble-ellipses-outline",
				href: "/text-back",
				needs: 2,
			},
			{
				key: "automations",
				title: "Automations",
				detail: "Follow-ups Gandalf runs for you: on, off, try",
				icon: "repeat-outline",
				href: "/automations",
				needs: 1,
			},
			{ key: "settings", title: "Settings", detail: "Your computer, simulation, unpair", icon: "settings-outline", href: "/settings", needs: 1 },
		],
	},
];

export const MORE_PLACES: MorePlace[] = MORE_GROUPS.flatMap((g) => g.places);

/** The contract versions this app speaks. */
export const CONTRACT_VERSIONS: readonly number[] = [1, 2];
export const CONTRACT_VERSION = 2;

/**
 * The versions a `/healthz` answer says the computer serves. As built since 2026-12-13 that is
 * `versions`; an answer without it names only `version` (before that date the computer said `1`
 * while serving v2, so such a computer gets only its v1 places: fail closed). Null when unreadable.
 */
export function servedVersions(h: { version?: unknown; versions?: unknown } | null | undefined): number[] | null {
	if (!h) return null;
	if (Array.isArray(h.versions)) {
		const vs = h.versions.filter((v): v is number => Number.isSafeInteger(v));
		return vs.length > 0 ? vs : null;
	}
	return Number.isSafeInteger(h.version) ? [h.version as number] : null;
}

/** True when the computer serves v1, the version the app's core (Today, Inbox, Approve, Ask) needs. */
export function speaksCore(versions: number[] | null): boolean {
	return versions === null || versions.includes(1);
}

export function groupsFor(versions: readonly number[] | null = CONTRACT_VERSIONS): MoreGroup[] {
	const vs = versions ?? CONTRACT_VERSIONS;
	return MORE_GROUPS.map((g) => ({ ...g, places: g.places.filter((p) => vs.includes(p.needs)) })).filter((g) => g.places.length > 0);
}

export function placesFor(versions: readonly number[] | null = CONTRACT_VERSIONS): MorePlace[] {
	const vs = versions ?? CONTRACT_VERSIONS;
	return MORE_PLACES.filter((p) => vs.includes(p.needs));
}
