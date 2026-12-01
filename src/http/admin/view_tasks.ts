import type { Hold, HoldMessage } from "../../services/office/holds.js";
import { KEPT_STOP } from "../../services/office/holds.js";
import type { UrgentItem } from "../../services/office/urgent_close.js";
import { block, links, note, pagehead, said, stack } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * The two pages a row of /tasks opens (F-03a): the second page of an urgent item ("Close this
 * urgent item?") and the page of a held STOP, with the person's own words and its two answers.
 * Plain forms; every value goes through `html`.
 */

const hidden = (fields: Readonly<Record<string, string>>): SafeHtml =>
	html`${Object.entries(fields).map(
		([name, value]) =>
			html`<input type="hidden" name="${name}" value="${value}">`,
	)}`;

const shown = (notice: string | undefined): SafeHtml | string =>
	notice === undefined ? "" : note(notice);

function facts(
	rows: readonly (readonly [string, SafeHtml | string | number])[],
): SafeHtml {
	return html`<div class="panel"><dl class="facts">${rows.map(
		([term, value]) => html`<dt>${term}</dt><dd>${value}</dd>`,
	)}</dl></div>`;
}

/** "Close this urgent item?": what it is, who, when, and one yes. */
export function urgentPage(
	item: UrgentItem,
	fmt: Formatter,
	notice?: string,
): SafeHtml {
	const { ref } = item;
	return page({
		title: "Close this urgent item",
		active: "/tasks",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: "Close this urgent item?",
			lede: "Yes marks it done and stops the reminders for this call.",
		})}
${shown(notice)}
${facts([
	["What", stack(said(item.title), said(item.body))],
	[
		"Who",
		item.contact_name === null && item.phone === null
			? "Not on file"
			: stack(said(item.contact_name), said(item.phone)),
	],
	["When", fmt.time(item.created_at)],
	["Reminders waiting", item.alerts_waiting],
])}
<form class="desk-actions" method="post" action="/urgent/${ref.kind}/${ref.id}/close">${hidden(
			{ seen: String(item.seen_ms), from: "tasks" },
		)}<button type="submit" class="btn-primary">Yes, close it</button></form>
${links(["/tasks", "Back to tasks"])}`,
	});
}

const CHANNEL_WORDS = { sms: "Text", email: "Email" } as const;

function heldMessage(hold: Hold, m: HoldMessage, fmt: Formatter): SafeHtml {
	const answer = m.can_clear
		? html`<form class="desk-actions" method="post" action="/tasks/${hold.task_id}/hold/clear">${hidden(
				{ seen: String(hold.seen_ms), message_id: m.id },
			)}<button type="submit">It was not a stop</button></form>`
		: note(KEPT_STOP, "neutral");
	return block(
		CHANNEL_WORDS[m.channel],
		html`${facts([
			["They wrote", said(m.body)],
			["From", said(m.from)],
			["When", fmt.time(m.received_at)],
		])}
${answer}`,
	);
}

/** A held STOP: the messages that hold the follow-ups, and the two answers that settle it. */
export function holdPage(
	hold: Hold,
	fmt: Formatter,
	notice?: string,
): SafeHtml {
	const stops = hold.can_stop.map(
		(channel) =>
			html`<form class="desk-actions" method="post" action="/tasks/${hold.task_id}/hold/stop">${hidden(
				{ seen: String(hold.seen_ms), channel },
			)}<button type="submit">Stop messages to them</button></form>`,
	);
	return page({
		title: "Settle this",
		active: "/tasks",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: "Settle this",
			lede: "Follow-ups to this person wait until each message below is settled.",
		})}
${shown(notice)}
${facts([["Who", hold.contact_name === null ? "Not on file" : said(hold.contact_name)]])}
${hold.messages.length === 0 ? note("No message holds them now.", "neutral") : hold.messages.map((m) => heldMessage(hold, m, fmt))}
${stops}
${links(["/tasks", "Back to tasks"])}`,
	});
}
