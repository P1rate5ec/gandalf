import type { IconName } from "./icons.js";

/**
 * The places of the record pages and the tabs inside them: the one table behind the rail, the
 * bottom bar, the tabs, More and Settings. Every address keeps the handler it always had; a
 * place only says where it is shown.
 */
export interface Tab {
	readonly href: string;
	readonly label: string;
	/** What the page holds, in one line (More and Settings). */
	readonly about: string;
}

export interface Place {
	readonly id:
		| "home"
		| "inbox"
		| "schedule"
		| "jobs"
		| "money"
		| "shop"
		| "assistant"
		| "settings";
	readonly href: string;
	readonly label: string;
	readonly icon: IconName;
	readonly tabs: readonly Tab[];
}

const tab = (href: string, label: string, about: string): Tab => ({
	href,
	label,
	about,
});

export const PLACES: readonly Place[] = [
	{
		id: "home",
		href: "/",
		label: "Home",
		icon: "home",
		tabs: [
			tab("/", "Home", "What is waiting for you, and the latest calls"),
			tab("/approvals", "Approvals", "What waits for your yes"),
			tab(
				"/reviews",
				"Reviews",
				"Your Google reviews and the replies you approve",
			),
			tab("/tasks", "Tasks", "Work that was asked for, urgent first"),
			tab(
				"/unanswered",
				"Unanswered questions",
				"What callers asked that has no answer yet",
			),
			tab(
				"/setup",
				"Setup",
				"What Gandalf needs before it answers, and the facts read from your website",
			),
		],
	},
	{
		id: "inbox",
		href: "/calls",
		label: "Inbox",
		icon: "inbox",
		tabs: [
			tab("/live", "Live now", "Calls and chats in progress"),
			tab("/calls", "Calls", "Every call, newest first"),
			tab("/contacts", "Contacts", "The people on file"),
			tab(
				"/resale/inquiries",
				"Inquiries",
				"Buyers who wrote about something for sale",
			),
		],
	},
	{
		id: "schedule",
		href: "/appointments",
		label: "Schedule",
		icon: "appointments",
		tabs: [
			tab("/appointments", "Appointments", "Booked visits, upcoming first"),
		],
	},
	{
		id: "jobs",
		href: "/jobs",
		label: "Jobs",
		icon: "jobs",
		tabs: [
			tab("/leads", "Leads", "Work people asked for"),
			tab("/estimates", "Estimates", "Prices you offer for work"),
			tab("/jobs", "Jobs", "Work that is agreed, and its change orders"),
			tab(
				"/suppliers",
				"Suppliers",
				"Who you buy from, and what is on the way",
			),
		],
	},
	{
		id: "money",
		href: "/money",
		label: "Money",
		icon: "money",
		tabs: [
			tab("/money", "Money", "Who owes what, and what came in"),
			tab("/invoices", "Invoices", "What you billed, and what was paid"),
			tab("/resale/sales", "Sales", "What you sold from the shop"),
			tab(
				"/reports",
				"Reports",
				"Calls, leads, estimates and money by week or month",
			),
		],
	},
	{
		id: "shop",
		href: "/resale",
		label: "Shop",
		icon: "shop",
		tabs: [
			tab("/resale", "Resale desk", "Holds, offers and margins at a glance"),
			tab("/resale/stock", "Stock", "Items you have, or have written up"),
			tab("/resale/buying", "Buying", "Goods people offer you"),
			tab("/products", "Products", "What callers are quoted from"),
			tab("/offers", "Offers", "Product requests, and prices discussed"),
		],
	},
	{
		id: "assistant",
		href: "/assistant",
		label: "Assistant",
		icon: "assistant",
		tabs: [
			tab("/assistant", "Activity", "What your assistant did and asks"),
			tab("/routines", "Routines", "What your assistant does on a schedule"),
			tab("/desk", "Computer", "What it may do on your computer"),
		],
	},
	{
		id: "settings",
		href: "/settings",
		label: "Settings",
		icon: "settings",
		tabs: [
			tab("/settings", "Settings", "Everything you can set up"),
			tab(
				"/functions",
				"Automatic messages",
				"Reminders and follow-ups, each on or off",
			),
			tab(
				"/follow-ups",
				"Waiting and sent",
				"Messages that wait for you, and those made",
			),
			tab("/price-book", "Price book", "What you charge"),
			tab(
				"/settings/style",
				"Your writing style",
				"How drafts to customers sound like you",
			),
			tab(
				"/connections",
				"Connections",
				"Gmail, Calendar and QuickBooks: on, off, and what each may see",
			),
		],
	},
];

/** The bottom bar on a phone; the layout adds More. */
export const BAR: readonly Place["id"][] = [
	"home",
	"inbox",
	"assistant",
	"jobs",
];

export const MORE_PATH = "/more";

/** The place whose tabs hold this list address. */
export function placeOf(active: string): Place | undefined {
	return PLACES.find((place) => place.tabs.some((t) => t.href === active));
}
