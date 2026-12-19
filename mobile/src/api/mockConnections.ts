// The pretend computer's connections (D-157), answering like `src/owner/phone_api/routes_connections.ts`:
// everything starts off, a use can only be turned on when the sign-in allowed it, nothing is ever sent,
// and connecting itself is done on the computer. Fictional accounts and invoices only.

import { ApiError } from "./client";
import type { Connection, ConnectionGone, ConnectionSync, ConnectionsList, ConnectionUse, QuickBooksInvoice } from "./types";

const USES: Record<string, Omit<ConnectionUse, "on" | "granted">[]> = {
	gmail: [
		{
			key: "read_inquiries",
			title: "Read new inquiries",
			plain: "Reads new mail in the one label you pick and adds it to your inbox and leads. Nothing is changed in Gmail.",
		},
		{
			key: "draft_replies",
			title: "Draft replies",
			plain: "Puts replies and reminders you approve into your Gmail drafts. Gandalf never sends mail; you send it from Gmail.",
		},
	],
	calendar: [
		{
			key: "busy_times",
			title: "See when you're busy",
			plain: "Reads only busy and free times on the calendars you pick, so callers are not booked then. Event names are not read.",
		},
		{ key: "write_visits", title: "Add visits", plain: "Adds booked visits to the calendar you pick, each one after you approve it." },
	],
	quickbooks: [
		{
			key: "read_invoices",
			title: "Read open invoices",
			plain: "Reads open invoices and balances so you can see them next to Money. Nothing is changed in QuickBooks.",
		},
		{
			key: "draft_reminders",
			title: "Prepare overdue reminders",
			plain: "Writes a reminder for each overdue invoice for your yes; an approved one goes to your Gmail drafts.",
		},
	],
	google_business: [
		{
			key: "read_reviews",
			title: "Read reviews",
			plain: "Reads your business's Google reviews, flags low ratings and writes replies for your yes. Nothing is posted by itself.",
		},
		{ key: "reply_reviews", title: "Post replies you approve", plain: "Posts on Google the exact reply you approve in Approve, one at a time." },
	],
};

const TITLES: Record<string, [string, string]> = {
	gmail: ["Gmail", "Your business email"],
	calendar: ["Google Calendar", "Your calendar"],
	quickbooks: ["QuickBooks Online", "Your accounting"],
	google_business: ["Google reviews", "Your Google Business Profile"],
};

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}

function blank(name: string): Connection {
	const [title, about] = TITLES[name] ?? [name, ""];
	return {
		name,
		title,
		about,
		state: "not_connected",
		account: null,
		uses: (USES[name] ?? []).map((u) => ({ ...u, on: false, granted: false })),
		scopes: [],
		settings: { gmail_label: null, calendars: 0, write_calendar: null, environment: null, business: null },
		connected_at: null,
		last_sync_at: null,
		last_sync: "never",
		last_sync_note: null,
		connect_command: `pnpm connect ${name}`,
		waiting: 0,
	};
}

export class MockConnections {
	private readonly list: Connection[];
	private readonly invoices: QuickBooksInvoice[];

	constructor(private readonly now: () => Date) {
		const at = (h: number) => new Date(now().getTime() - h * 3_600_000).toISOString();
		const gmail: Connection = {
			...blank("gmail"),
			state: "off",
			account: "office@birchline.example",
			uses: (USES.gmail ?? []).map((u) => ({ ...u, on: true, granted: true })),
			scopes: ["https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/gmail.readonly"],
			settings: { gmail_label: "Gandalf", calendars: 0, write_calendar: null, environment: null },
			connected_at: at(30),
		};
		const calendar: Connection = {
			...blank("calendar"),
			state: "on",
			account: "Work",
			uses: (USES.calendar ?? []).map((u) => ({ ...u, on: u.key === "busy_times", granted: u.key === "busy_times" })),
			scopes: ["https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events.freebusy"],
			settings: { gmail_label: null, calendars: 1, write_calendar: null, environment: null },
			connected_at: at(50),
			last_sync_at: at(1),
			last_sync: "ok",
			last_sync_note: "4 busy times read.",
		};
		const reviews: Connection = {
			...blank("google_business"),
			state: "on",
			account: "Birchline Builders",
			uses: (USES.google_business ?? []).map((u) => ({ ...u, on: true, granted: true })),
			scopes: ["https://www.googleapis.com/auth/business.manage"],
			settings: { gmail_label: null, calendars: 0, write_calendar: null, environment: null, business: "Birchline Builders" },
			connected_at: at(70),
			last_sync_at: at(1),
			last_sync: "ok",
			last_sync_note: "3 reviews read, 1 low.",
		};
		this.list = [gmail, calendar, blank("quickbooks"), reviews];
		this.invoices = [];
	}

	private find(name: string): Connection {
		const c = this.list.find((x) => x.name === name);
		if (!c) refuse(404, "not_found", "There is no such connection.");
		return c;
	}

	all(): ConnectionsList {
		return {
			connections: this.list,
			how_to_connect:
				"Connecting happens on the computer, where you sign in to Google or QuickBooks in your own browser: run the command shown for each connection. Everything starts off.",
			can_reach_providers: true,
		};
	}

	switch(name: string, on: boolean): Connection {
		const c = this.find(name);
		if (c.state === "not_connected") refuse(409, "not_connected", `${c.title} is not connected. Connect it on the computer: ${c.connect_command}`);
		if (on && c.state === "needs_reconnect") refuse(409, "needs_reconnect", `${c.title} needs connecting again on the computer: ${c.connect_command}`);
		if (on && !c.uses.some((u) => u.on)) refuse(409, "no_uses", "Turn on at least one use first.");
		c.state = on ? "on" : "off";
		return c;
	}

	setUses(name: string, uses: string[]): Connection {
		const c = this.find(name);
		const known = c.uses.map((u) => u.key);
		if (uses.some((u) => !known.includes(u))) refuse(422, "unknown_use", `${c.title} has these uses: ${known.join(", ")}.`);
		if (c.state === "not_connected") refuse(409, "not_connected", `${c.title} is not connected.`);
		if (uses.some((u) => !c.uses.find((x) => x.key === u)?.granted))
			refuse(422, "not_granted", `That use was not allowed when you connected. Connect again on the computer with it ticked: ${c.connect_command}`);
		c.uses = c.uses.map((u) => ({ ...u, on: uses.includes(u.key) }));
		if (uses.length === 0 && c.state === "on") c.state = "off";
		return c;
	}

	sync(name: string): ConnectionSync {
		const c = this.find(name);
		if (c.state !== "on") return { outcome: "skipped", note: "It is off, so nothing was read.", connection: c };
		c.last_sync_at = this.now().toISOString();
		c.last_sync = "ok";
		c.last_sync_note =
			name === "gmail"
				? "0 new messages read."
				: name === "calendar"
					? "4 busy times read."
					: name === "google_business"
						? "3 reviews read, 1 low."
						: "0 open invoices read.";
		return { outcome: "ok", note: c.last_sync_note, connection: c };
	}

	disconnect(name: string): ConnectionGone {
		const c = this.find(name);
		if (c.state === "not_connected") refuse(409, "not_connected", `${c.title} is not connected.`);
		Object.assign(c, blank(name));
		return {
			disconnected: true,
			revoked: "revoked",
			note: "Disconnected. The provider no longer lets Gandalf in, and what was read through it is deleted here.",
		};
	}

	quickBooks(): { invoices: QuickBooksInvoice[]; as_of: string | null } {
		return { invoices: this.invoices, as_of: null };
	}
}
