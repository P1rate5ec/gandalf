import { leadSourceWords } from "../../domain/lead/source.js";
import { reportMoneyText } from "../../domain/pricing/index.js";
import {
	bucketLabel,
	minutesWords,
	type ReportPeriod,
} from "../../domain/reports/index.js";
import type {
	MoneySum,
	OwnerReport,
	ReportRow,
} from "../../services/reports/report.js";
import {
	briefWhenWords,
	WEEKDAY_NAMES,
	type WeeklyBriefSettings,
} from "../../services/reports/weekly_brief.js";
import { block, col, pagehead, table } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * The owner's reports on the computer (D-167): small bar charts of one measure each (one hue,
 * validated against the page's surfaces with the data-viz validator; a value beside every bar, so
 * nothing is told by colour or length alone), the numbers in a table beneath, and the weekly
 * brief's day and time. Counted by code (src/services/reports/report.ts); money through the
 * pricing words.
 */

const CHART_CSS = `
.viz { --bar: #257de0; display: grid; grid-template-columns: max-content 1fr max-content; gap: 6px 10px; align-items: center; margin: 0; }
@media (prefers-color-scheme: dark) { .viz { --bar: #338ced; } }
.viz dt { color: var(--text-secondary, inherit); font-size: 0.875rem; }
.viz dd { margin: 0; }
.viz .bar { display: block; height: 12px; min-width: 2px; background: var(--bar); border-radius: 0 4px 4px 0; }
.viz .val { font-variant-numeric: tabular-nums; }
@media (forced-colors: active) { .viz .bar { background: CanvasText; } }
`;

const money = (list: readonly MoneySum[]): string =>
	list.length === 0
		? "-"
		: list.map((m) => reportMoneyText(m.minor, m.currency)).join(", ");

/** One measure as horizontal bars; the label and value are text, the bar only shows size. */
function bars(
	title: string,
	period: ReportPeriod,
	rows: readonly ReportRow[],
	value: (r: ReportRow) => number,
	shown: (r: ReportRow) => string = (r) => String(value(r)),
): SafeHtml {
	const most = Math.max(1, ...rows.map(value));
	const summary = rows
		.map((r) => `${bucketLabel(period, r.key)}: ${shown(r)}`)
		.join("; ");
	return html`<figure><figcaption><b>${title}</b></figcaption>
<dl class="viz" role="img" aria-label="${title}. ${summary}">${rows.map((r) => {
		const pct = Math.round((Math.max(0, value(r)) / most) * 100);
		return html`<dt>${bucketLabel(period, r.key)}${r.partial ? " (so far)" : ""}</dt><dd><span class="bar" style="width: ${String(pct)}%" title="${bucketLabel(period, r.key)}: ${shown(r)}"></span></dd><dd class="val">${shown(r)}</dd>`;
	})}</dl></figure>`;
}

/** The currency most of the money was in, for the paid chart; null with none. */
function mainCurrency(rows: readonly ReportRow[]): string | null {
	const seen = new Map<string, number>();
	for (const r of rows)
		for (const m of r.money.paid)
			seen.set(m.currency, (seen.get(m.currency) ?? 0) + 1);
	return [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function briefForm(s: WeeklyBriefSettings, fmt: Formatter): SafeHtml {
	return html`<form class="desk-actions" method="post" action="/reports/weekly-brief">
<label class="field"><span>Send it</span><select name="enabled"><option value="on"${s.enabled ? " selected" : ""}>On</option><option value="off"${s.enabled ? "" : " selected"}>Off</option></select></label>
<label class="field"><span>Day</span><select name="weekday">${WEEKDAY_NAMES.map((name, i) => html`<option value="${String(i)}"${i === s.weekday ? " selected" : ""}>${name}</option>`)}</select></label>
<label class="field"><span>Time (${s.timezone})</span><input name="at" value="${s.at}" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" required></label>
<button type="submit" class="btn-primary">Save</button></form>
<p class="hint" role="status">${s.enabled ? `On: ${briefWhenWords(s)}.` : "Off."}${s.next_run_at === null ? "" : html` Next: ${fmt.timeInText(s.next_run_at)}.`}${s.last_sent_at === null ? "" : html` Last sent: ${fmt.timeInText(s.last_sent_at)}.`} It goes to your assistant's page and the phone app (and as a push when alerts are on).</p>`;
}

export function reportsPage(
	view: {
		readonly report: OwnerReport;
		readonly brief: WeeklyBriefSettings;
		readonly preview: string | null;
	},
	fmt: Formatter,
): SafeHtml {
	const { report } = view;
	const period = report.period;
	const rows = report.rows;
	const currency = mainCurrency(rows);
	const other = period === "week" ? "month" : "week";
	return page({
		title: "Reports",
		active: "/reports",
		fmt,
		body: html`<style>${CHART_CSS}</style>${pagehead({
			title: "Reports",
			lede: `By ${period}, in ${report.timezone}; the last one is counted up to now. Demo records are left out.`,
		})}
<p><a href="/reports?period=${other}">Show by ${other}</a></p>
${block(
	"At a glance",
	html`${bars("Calls answered", period, rows, (r) => r.calls.answered)}
${bars("New leads", period, rows, (r) => r.leads.total)}
${
	currency === null
		? ""
		: bars(
				`Paid (${currency})`,
				period,
				rows,
				(r) => r.money.paid.find((m) => m.currency === currency)?.minor ?? 0,
				(r) => money(r.money.paid.filter((m) => m.currency === currency)),
			)
}`,
	"Each bar's number is beside it; the full numbers are in the table",
)}
${table(
	"The numbers",
	[
		col(period === "week" ? "Week" : "Month", "label"),
		col("Calls answered", "num"),
		col("Calls missed", "num"),
		col("New leads · phone, web, email, other", "text"),
		col("Got an estimate", "num"),
		col("Became a job", "num"),
		col("Estimates sent · accepted", "text"),
		col("Invoiced", "text"),
		col("Paid", "text"),
		col("Answer time · middle", "text"),
	],
	rows.map((r) => ({
		cells: [
			`${bucketLabel(period, r.key)}${r.partial ? " (so far)" : ""}`,
			r.calls.answered,
			r.calls.missed,
			`${r.leads.total} · ${r.leads.phone}, ${r.leads.website}, ${r.leads.email}, ${r.leads.other}${r.leads.sources.length === 0 ? "" : ` (${r.leads.sources.map((x) => `${leadSourceWords(x.source)} ${x.count}`).join(", ")})`}`,
			r.leads.to_estimate_pct === null
				? "-"
				: `${r.leads.estimate_sent} (${r.leads.to_estimate_pct}%)`,
			r.leads.to_job_pct === null
				? "-"
				: `${r.leads.became_job} (${r.leads.to_job_pct}%)`,
			`${r.estimates.sent} · ${r.estimates.accepted}`,
			money(r.money.invoiced),
			money(r.money.paid),
			r.response.median_minutes === null
				? r.response.waiting > 0
					? `${r.response.waiting} waiting`
					: "-"
				: `${minutesWords(r.response.median_minutes)}${r.response.waiting > 0 ? `, ${r.response.waiting} waiting` : ""}`,
		],
	})),
)}
<p class="hint">Overdue now: ${report.overdue.count === 0 ? "none" : `${report.overdue.count} invoice${report.overdue.count === 1 ? "" : "s"}, ${money(report.overdue.sums)}`}. Simulated calls are counted with the rest${rows.some((r) => r.calls.simulated > 0) ? ` (${rows.reduce((n, r) => n + r.calls.simulated, 0)} in these ${period}s)` : ""}.</p>
${block("Weekly brief", html`${briefForm(view.brief, fmt)}${view.preview === null ? "" : html`<details><summary>What it would say now</summary><p class="pre-line">${view.preview}</p></details>`}`, "Last week's figures and what waits for you, written by code on the day and time you pick")}`,
	});
}
