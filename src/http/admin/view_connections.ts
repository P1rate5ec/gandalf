import type { WaitingDraft } from "../../services/connections/drafts.js";
import type {
	ConnectionView,
	QuickBooksInvoiceView,
} from "../../services/connections/views.js";
import {
	block,
	col,
	details,
	pagehead,
	pill,
	said,
	stack,
	table,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { buttonForm } from "./view_functions.js";

/*
 * Connections (D-157): Gmail, Google Calendar and QuickBooks Online, each with its state, account,
 * uses (ticked to turn on, unticked to turn off), last read, and the buttons to switch, read now and
 * disconnect. Connecting is done in the terminal (`pnpm connect ...`), where Bobby signs in in his
 * own browser. Below: what waits for his yes, with the exact words a yes covers, and QuickBooks's
 * open invoices. No token, secret or client id is ever on this page.
 */

/** Review F-5 (D-161): Google's revocation ends the whole permission, for both Google connections. */
const SHARED_GOOGLE =
	"Gmail and Google Calendar share one Google permission. While the other one is connected, disconnecting this one deletes its sign-in and what was read here but does not tell Google, so the other keeps working. Disconnecting the last of the two ends Google's permission.";

const STATE: Record<
	ConnectionView["state"],
	{ words: string; tone: "mint" | "copper" | "danger" | "neutral" }
> = {
	not_connected: { words: "Not connected", tone: "neutral" },
	off: { words: "Connected, off", tone: "copper" },
	on: { words: "On", tone: "mint" },
	needs_reconnect: { words: "Needs connecting again", tone: "danger" },
};

function usesForm(v: ConnectionView): SafeHtml {
	return html`<form method="post" action="/connections/${v.name}/uses" class="connection-uses"><fieldset><legend>What ${v.title} may be used for</legend>${v.uses.map(
		(u) =>
			html`<p><label><input type="checkbox" name="use_${u.key}" value="on"${u.on ? html` checked` : ""}${u.granted ? "" : html` disabled`}> <b>${u.title}</b></label><br><span class="hint">${u.plain}${u.granted ? "" : " Not allowed when you connected: connect again with it."}</span></p>`,
	)}<button type="submit">Save uses</button></fieldset></form>`;
}

function card(v: ConnectionView, fmt: Formatter, reachable: boolean): SafeHtml {
	const state = STATE[v.state];
	const live = v.state !== "not_connected";
	const lastRead =
		v.last_sync_at === null
			? "Not read yet."
			: html`Last read ${fmt.time(v.last_sync_at)}: ${v.last_sync === "failed" ? "it did not work. " : ""}${v.last_sync_note ?? ""}`;
	const settings: string[] = [];
	if (v.name === "gmail" && v.settings.gmail_label !== null)
		settings.push(
			`Label read: ${v.settings.gmail_label} (only mail with this label is read)`,
		);
	else if (v.name === "gmail" && (v.state === "on" || v.state === "off"))
		settings.push(
			'Label read: none chosen, so no mail is read. Make a Gmail label named "Gandalf" and put inquiries in it, or run: pnpm connect label <name>',
		);
	if (v.name === "calendar") {
		settings.push(
			`Calendars for busy times: ${v.settings.calendars.length === 0 ? "none picked" : v.settings.calendars.join(", ")}`,
		);
		settings.push(
			`Calendar for visits: ${v.settings.write_calendar ?? "none picked"}`,
		);
	}
	if (v.name === "quickbooks" && v.settings.environment !== null)
		settings.push(
			`QuickBooks ${v.settings.environment === "sandbox" ? "sandbox (practice) company" : "company"}`,
		);
	return html`<section class="panel connection" aria-labelledby="conn-${v.name}">
<h2 id="conn-${v.name}">${v.title} ${pill(state.words, state.tone)}</h2>
<p>${v.about}${v.account === null ? "" : html`: <b>${v.account}</b>`}.</p>
${
	live
		? html`<p>${lastRead}</p>${settings.length === 0 ? "" : html`<ul>${settings.map((s) => html`<li>${s}</li>`)}</ul>`}
${v.state === "needs_reconnect" ? "" : usesForm(v)}
<div class="connection-actions">${
				v.state === "on"
					? buttonForm(`/connections/${v.name}/switch`, "Turn off", {
							on: "off",
						})
					: v.state === "off"
						? buttonForm(
								`/connections/${v.name}/switch`,
								"Turn on",
								{ on: "on" },
								"primary",
							)
						: ""
			}${v.state === "on" && reachable ? buttonForm(`/connections/${v.name}/sync`, "Read now") : ""}${
				reachable
					? buttonForm(`/connections/${v.name}/disconnect`, "Disconnect")
					: ""
			}</div>
<p class="hint">Scopes granted: ${v.scopes.length === 0 ? "none" : v.scopes.join(", ")}</p>${
				v.name === "quickbooks"
					? ""
					: html`<p class="hint">${SHARED_GOOGLE}</p>`
			}`
		: ""
}
${details(
	live ? "How to connect again or add a use" : "How to connect",
	html`<p class="hint">In a terminal on this computer, run <code>${v.connect_command}</code> and sign in in your own browser. Everything starts off.</p>`,
)}
</section>`;
}

export function connectionsPage(input: {
	readonly views: readonly ConnectionView[];
	readonly drafts: readonly WaitingDraft[];
	readonly invoices: readonly QuickBooksInvoiceView[];
	readonly reachable: boolean;
	readonly fmt: Formatter;
}): SafeHtml {
	const { fmt } = input;
	return page({
		title: "Connections",
		active: "/connections",
		fmt,
		body: html`${pagehead({
			title: "Connections",
			lede: "Use what you already have, and choose what Gandalf may see. Each connection is off until you turn it on. Gandalf never sends mail: replies you approve go to your Gmail drafts.",
		})}${
			input.reachable
				? ""
				: html`<p class="note">This page cannot reach Google or QuickBooks (the connections are not set up for it), so it can switch and narrow, but not read or disconnect. Read and disconnect in the terminal instead.</p>${details(
						"How",
						html`<p class="hint">Run <code>pnpm connect sync</code> or <code>pnpm connect disconnect</code> with the connection's name.</p>`,
					)}`
		}<div class="place-list">${input.views.map((v) => card(v, fmt, input.reachable))}</div>
${block(
	"Waiting for your yes",
	table(
		"Prepared from your connections",
		[
			col("What", "name"),
			col("The exact words", "wide"),
			col("Answer", "status"),
		],
		input.drafts.map((d) => ({
			cells: [
				stack(d.title, html`Until ${fmt.time(d.expires_at)}`),
				html`<pre>${said(d.payload)}</pre>`,
				html`${buttonForm(`/connections/drafts/${d.id}`, "Yes", { answer: "approve", shown_sha256: d.payload_sha256 }, "primary")}${buttonForm(`/connections/drafts/${d.id}`, "No", { answer: "decline", shown_sha256: d.payload_sha256 })}`,
			],
		})),
		"Nothing waits.",
	),
)}
${block(
	"QuickBooks: open invoices",
	table(
		"Open invoices in QuickBooks",
		[
			col("Invoice", "name"),
			col("Customer", "wide"),
			col("Balance", "num"),
			col("Due", "status"),
		],
		input.invoices.map((i) => ({
			cells: [
				i.number ?? "-",
				i.customer ?? "-",
				fmt.money(i.balance_minor, i.currency),
				i.due_on === null
					? "-"
					: i.overdue
						? pill(`Overdue since ${i.due_on}`, "danger")
						: i.due_on,
			],
		})),
		'None read. Connect QuickBooks and turn on "Read open invoices".',
	),
	"Read from QuickBooks; not added to Money's own totals, so nothing is counted twice.",
)}`,
	});
}
