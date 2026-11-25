import type { Running, Sending } from "../../domain/heartbeat/words.js";
import { type BoardRow, IN_OUTBOX } from "../../services/follow_ups/board.js";
import {
	col,
	note,
	pagehead,
	pill,
	stack,
	table,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { clockStrip } from "./view_clock.js";

/** The words every simulated delivery carries, on every page. */
export const SIMULATED_LABEL = "SIMULATED, NOT SENT";

/** Beside a sending worker a row of the outbox may have gone, and these pages cannot tell. */
export const outboxLabel = (sending: Sending): string =>
	sending === "on" ? "IN THE OUTBOX" : SIMULATED_LABEL;

export const simulatedPill = (label: string = SIMULATED_LABEL): SafeHtml =>
	pill(label, "flag");

/** The note both pages carry, in words that hold whatever the worker does. */
export const outboxNote = (sending: Sending): SafeHtml =>
	note(
		sending === "on"
			? "Every message here is a row in the outbox. Whether one went out is not shown on this page."
			: `Every message here is ${SIMULATED_LABEL}: it is a row in the outbox.`,
	);

/** A small form with one button; hidden fields only. */
export function buttonForm(
	path: string,
	label: string,
	fields: Readonly<Record<string, string>> = {},
): SafeHtml {
	return html`<form class="desk-actions" method="post" action="${path}">${Object.entries(
		fields,
	).map(
		([name, value]) =>
			html`<input type="hidden" name="${name}" value="${value}">`,
	)}<button type="submit">${label}</button></form>`;
}

function state(row: BoardRow, sending: Sending): SafeHtml {
	switch (row.state) {
		case "simulated":
			return simulatedPill(outboxLabel(sending));
		case "owner_task":
			return pill("owner task raised", "mint");
		case "inbound":
			return pill("inbound", "mint");
		case "waiting":
			return stack(
				pill("waiting", "neutral"),
				`waiting for: ${words(row.waiting_for ?? "unknown")}`,
			);
	}
}

function last(
	row: BoardRow,
	fmt: Formatter,
	sending: Sending,
): SafeHtml | string {
	if (row.last === null) return "-";
	const { at, reason } = row.last;
	const outcome =
		sending === "on" && row.last.outcome === IN_OUTBOX
			? "in the outbox"
			: row.last.outcome;
	const when = at === null ? "now, if it ran" : fmt.time(at);
	return stack(
		words(reason === null ? outcome : `${outcome}: ${reason}`),
		when,
	);
}

function evidence(row: BoardRow, sending: Sending): SafeHtml | string {
	const parts: SafeHtml[] = [];
	if (row.outbox_id !== null)
		parts.push(
			html`<a href="/follow-ups/outbox/${row.outbox_id}">outbox row</a> ${simulatedPill(outboxLabel(sending))}`,
		);
	if (row.call_id !== null)
		parts.push(html`<a href="/calls/${row.call_id}">call</a>`);
	if (row.task_id !== null) parts.push(html`<a href="/tasks">task</a>`);
	if (parts.length === 0)
		return row.sent_under === null
			? "none"
			: `none of its own; shared trigger ${sending === "on" ? "is in the outbox" : "sent"} under ${row.sent_under}`;
	return html`${parts.map((part, i) => html`${i === 0 ? "" : " "}${part}`)}`;
}

/** The 30 functions. A function is shown as working only with a row or a call behind it. */
export function functionsPage(
	rows: readonly BoardRow[],
	fmt: Formatter,
	running: Running,
): SafeHtml {
	const { sending } = running;
	const count = (s: BoardRow["state"]) =>
		rows.filter((row) => row.state === s).length;
	return page({
		title: "Functions",
		active: "/functions",
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Follow-ups",
			title: "The 30 functions",
			tags: simulatedPill(outboxLabel(sending)),
			lede: `${count("simulated")} with a simulated message, ${count("inbound")} with a call behind them, ${count("owner_task")} with an owner task, ${count("waiting")} waiting. Every switch ships off.`,
		})}${clockStrip(running)}${outboxNote(sending)}${table(
			"Functions",
			[
				col("No.", "num"),
				col("Function", "name"),
				col("State", "wide"),
				col("Switch", "status"),
				col("Last decision", "wide"),
				col("Evidence", "wide"),
				col("Try it", "status"),
			],
			rows.map((row) => ({
				cells: [
					row.number,
					row.note === null ? row.name : stack(row.name, row.note),
					state(row, sending),
					html`${row.switch_on ? "on" : "off"}${buttonForm(
						`/functions/${row.number}/switch`,
						row.switch_on ? "Turn off" : "Turn on",
						{ enabled: row.switch_on ? "off" : "on" },
					)}`,
					last(row, fmt, sending),
					evidence(row, sending),
					row.can_simulate
						? buttonForm(`/functions/${row.number}/simulate`, "Simulate")
						: "place a test call",
				],
			})),
		)}`,
	});
}
