import type {
	CallListRow,
	CallPage,
	HeatCell,
	Overview,
} from "../../services/inspection.js";
import {
	CHEVRON,
	type Column,
	col,
	emptyState,
	flags,
	pagehead,
	pill,
	type Row,
	stat,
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
			c.turn_count,
		],
	}));
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function heatmap(cells: readonly HeatCell[]): SafeHtml {
	const max = cells.reduce((n, cell) => Math.max(n, cell.count), 0);
	const level = (day: number, hour: number): number => {
		const found = cells.find((cell) => cell.day === day && cell.hour === hour);
		if (found === undefined || max === 0) return 0;
		return Math.min(3, Math.ceil((found.count / max) * 3));
	};
	const hours = [8, 10, 12, 14, 16, 18];
	const cell = (day: string, dayIndex: number, hour: number): SafeHtml => {
		const cls = `heat-cell heat-${level(dayIndex, hour)}`;
		return html`<span class="${cls}" title="${day} ${hour}:00 UTC"></span>`;
	};
	return html`<div class="heat" role="img" aria-label="Call volume by day and hour, UTC">${DAYS.map(
		(day, dayIndex) =>
			html`<div class="heat-row"><span class="heat-day">${day}</span>${hours.map(
				(hour) => cell(day, dayIndex, hour),
			)}</div>`,
	)}<p class="heat-scale"><span>Less</span><span class="heat-cell heat-1"></span><span class="heat-cell heat-2"></span><span class="heat-cell heat-3"></span><span>More</span></p></div>`;
}

const CALL_COLUMNS: readonly Column[] = [
	col("Started", "time"),
	col("From", "contact"),
	col("End reason", "label"),
	col("Urgent", "status"),
	col("Flags", "flags"),
	col("Turns", "num"),
];

/** Calls as a list of whole-row links (overview). */
function callFeed(
	caption: string,
	rows: readonly CallListRow[],
	fmt: Formatter,
	emptyText: string,
): SafeHtml {
	if (rows.length === 0) return emptyState(caption, emptyText, "calls");
	return html`<div class="panel feed-panel"><ol class="feed" aria-label="${caption}">${rows.map(
		(c) =>
			html`<li><a href="/calls/${c.id}" class="feed-row${c.urgent ? " is-urgent" : ""}"><span class="feed-when">${fmt.time(c.started_at)}</span><span class="feed-from">${maskPhone(c.from_e164)}</span><span class="feed-what">${c.end_reason === null ? "-" : words(c.end_reason)}</span><span class="feed-tags">${urgentPill(c.urgent)}${flags(c)}</span><span class="feed-turns"><b>${c.turn_count}</b> ${c.turn_count === 1 ? "turn" : "turns"}</span>${CHEVRON}</a></li>`,
	)}</ol></div>`;
}

export function overviewPage(data: Overview, fmt: Formatter): SafeHtml {
	const openTasks = data.open_tasks_by_kind.reduce((n, k) => n + k.count, 0);
	const turns = data.recent_calls.reduce((n, c) => n + c.turn_count, 0);
	const recent = data.recent_calls.length;
	const urgent = data.urgent_calls.length;
	const kinds = data.open_tasks_by_kind.map((k) =>
		stat(k.count, words(k.kind), k.kind === "urgent" ? "danger" : "copper"),
	);
	return page({
		title: "Overview",
		active: "/",
		fmt,
		body: html`${pagehead({
			eyebrow: "Overview",
			title: "Receptionist activity",
			lede: "The calls the receptionist handled most recently, and the work they left waiting for a person.",
		})}
<ul class="stats stats-hero" aria-label="At a glance">
${stat(recent, "recent calls", recent > 0 ? "mint" : "neutral", "latest, up to 10")}
${stat(turns, "turns", "neutral", "across recent calls")}
${stat(urgent, "urgent calls", urgent > 0 ? "danger" : "neutral", "latest, up to 10")}
${stat(openTasks, "open tasks", openTasks > 0 ? "copper" : "neutral", "waiting for a person")}
${stat(data.lead_count, "leads", "neutral", "on file")}
${stat(data.booked_appointments, "bookings", "mint", "still booked")}
</ul>
<section class="block"><div class="block-head"><h2>Activity by time</h2><p class="hint">calls by UTC hour, last 7 days</p></div>
${heatmap(data.heatmap)}
</section>
<section class="block"><div class="block-head"><h2>Open tasks by kind</h2><p class="hint">open and in progress</p></div>
${kinds.length === 0 ? emptyState("Open tasks", "No open tasks.", "tasks") : html`<ul class="stats">${kinds}</ul>`}
</section>
<section class="block"><div class="block-head"><h2>Urgent calls</h2><p class="hint">newest first</p></div>
${callFeed("Urgent calls", data.urgent_calls, fmt, "No urgent calls.")}
</section>
<section class="block"><div class="block-head"><h2>Recent calls</h2><p class="hint"><a href="/calls">All calls</a></p></div>
${callFeed("Recent calls", data.recent_calls, fmt, "No calls yet.")}
</section>`,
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
			eyebrow: "Activity",
			title: "Calls",
			lede: "Newest first. Numbers are masked here; open a call for the full record.",
		})}
${table("Calls", CALL_COLUMNS, callRows(data.rows, fmt), "No calls yet.")}
${next}`,
	});
}
