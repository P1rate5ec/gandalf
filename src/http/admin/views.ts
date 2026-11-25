import type {
	CallListRow,
	CallPage,
	Overview,
} from "../../services/inspection.js";
import {
	block,
	CHEVRON,
	type Column,
	col,
	emptyState,
	flags,
	pagehead,
	pill,
	type Row,
	table,
	words,
} from "./components.js";
import { type Formatter, maskPhone } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

export {
	appointmentsPage,
	leadsPage,
	offersPage,
	productsPage,
	tasksPage,
} from "./view_lists.js";

const urgentPill = (urgent: boolean): SafeHtml | string =>
	urgent ? pill("urgent", "danger") : "";

export function callRows(rows: readonly CallListRow[], fmt: Formatter): Row[] {
	return rows.map((c) => ({
		cells: [
			html`<a href="/calls/${c.id}">${fmt.time(c.started_at)}</a>`,
			maskPhone(c.from_e164),
			c.end_reason === null ? "-" : words(c.end_reason),
			c.urgent ? pill("urgent", "danger") : "no",
			flags(c),
		],
	}));
}

const CALL_COLUMNS: readonly Column[] = [
	col("Started", "time"),
	col("From", "contact"),
	col("End reason", "label"),
	col("Urgent", "status"),
	col("Flags", "flags"),
];

/** Calls as a list of whole-row links (Home). */
function callFeed(
	caption: string,
	rows: readonly CallListRow[],
	fmt: Formatter,
	emptyText: string,
): SafeHtml {
	if (rows.length === 0) return emptyState(caption, emptyText, "calls");
	return html`<div class="panel feed-panel"><ol class="feed" aria-label="${caption}">${rows.map(
		(c) =>
			html`<li><a href="/calls/${c.id}" class="feed-row${c.urgent ? " is-urgent" : ""}"><span class="feed-when">${fmt.time(c.started_at)}</span><span class="feed-from">${maskPhone(c.from_e164)}</span><span class="feed-what">${c.end_reason === null ? "-" : words(c.end_reason)}</span><span class="feed-tags">${urgentPill(c.urgent)}${flags(c)}</span>${CHEVRON}</a></li>`,
	)}</ol></div>`;
}

/** Open work by kind: the word first, how many after it. */
function openWork(data: Overview): SafeHtml {
	if (data.open_tasks_by_kind.length === 0)
		return emptyState("Open work", "Nothing is waiting.", "tasks");
	return html`<div class="panel"><ul class="work" aria-label="Open work">${data.open_tasks_by_kind.map(
		(k) =>
			html`<li><a href="/tasks">${words(k.kind)}</a> <b>${k.count}</b></li>`,
	)}</ul></div>`;
}

export function overviewPage(data: Overview, fmt: Formatter): SafeHtml {
	return page({
		title: "Home",
		active: "/",
		fmt,
		body: html`${pagehead({
			title: "Home",
			lede: "What is waiting for you, and the latest calls.",
		})}
${block("Open work", openWork(data))}
${block("Urgent calls", callFeed("Urgent calls", data.urgent_calls, fmt, "No urgent calls."), "newest first")}
${block(
	"Recent calls",
	callFeed("Recent calls", data.recent_calls, fmt, "No calls yet."),
	html`<a href="/calls">All calls</a>`,
)}`,
	});
}

export function callsPage(data: CallPage, fmt: Formatter): SafeHtml {
	const next =
		data.next_before === null
			? ""
			: html`<p class="pager"><a href="/calls?before=${encodeURIComponent(data.next_before.toISOString())}" rel="next" class="btn btn-ghost">Older calls${CHEVRON}</a></p>`;
	return page({
		title: "Calls",
		active: "/calls",
		fmt,
		body: html`${pagehead({
			title: "Calls",
			lede: "Newest first. Numbers are masked here; open a call for the full record.",
		})}
${table("Calls", CALL_COLUMNS, callRows(data.rows, fmt), "No calls yet.")}
${next}`,
	});
}
