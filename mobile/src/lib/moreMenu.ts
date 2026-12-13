import type { IconName } from "../ui/components";

/**
 * The More tab's places, in groups. `needs` names the contract version a place requires. The
 * computer's `/healthz` still answers `version: 1` although it serves v2, so the app cannot tell a
 * v1 computer from a v2 one yet; a v2 place on an older computer shows "There is nothing here".
 */
export type MorePlace = { key: string; title: string; detail: string; icon: IconName; href: string; needs: 1 | 2 };
export type MoreGroup = { title: string; places: MorePlace[] };

export const MORE_GROUPS: MoreGroup[] = [
	{
		title: "People",
		places: [
			{ key: "calls", title: "Calls", detail: "Every call, with what was said and the call note", icon: "call-outline", href: "/calls", needs: 2 },
			{ key: "contacts", title: "Contacts", detail: "Find anyone, edit names and notes, message them", icon: "people-outline", href: "/contacts", needs: 2 },
			{ key: "leads", title: "Leads", detail: "People who asked for work or a product", icon: "person-add-outline", href: "/leads", needs: 2 },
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
			{ key: "unanswered", title: "Unanswered questions", detail: "What callers asked that Gandalf couldn't answer", icon: "help-circle-outline", href: "/unanswered", needs: 2 },
			{ key: "alerts", title: "Alerts", detail: "Urgent calls flagged for you", icon: "notifications-outline", href: "/alerts", needs: 2 },
			{ key: "automations", title: "Automations", detail: "Follow-ups Gandalf runs for you: on, off, try", icon: "repeat-outline", href: "/automations", needs: 1 },
			{ key: "settings", title: "Settings", detail: "Your computer, simulation, unpair", icon: "settings-outline", href: "/settings", needs: 1 },
		],
	},
];

export const MORE_PLACES: MorePlace[] = MORE_GROUPS.flatMap((g) => g.places);

export const CONTRACT_VERSION = 2;

export function groupsFor(version: number = CONTRACT_VERSION): MoreGroup[] {
	return MORE_GROUPS.map((g) => ({ ...g, places: g.places.filter((p) => p.needs <= version) })).filter((g) => g.places.length > 0);
}

export function placesFor(version: number = CONTRACT_VERSION): MorePlace[] {
	return MORE_PLACES.filter((p) => p.needs <= version);
}
