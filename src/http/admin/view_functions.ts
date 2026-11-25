import { ownerSentence } from "../../domain/design/owner_words.js";
import type { BoardRow } from "../../services/follow_ups/board.js";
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
import { page, SENDING_LINE } from "./layout.js";

/**
 * The words every message that was made carries, on every page. It claims neither that the
 * message went out nor that it did not: the sending worker can send such a row (C3).
 */
export const SIMULATED_LABEL = "In the outbox";

export const simulatedPill = (): SafeHtml => pill(SIMULATED_LABEL, "flag");

/** What a page that lists messages says about them, beside what is known about sending. */
export const deliveryNote = (): SafeHtml =>
	note(
		html`A message that was made is marked ${simulatedPill()} ${SENDING_LINE}.`,
		"neutral",
	);

/** A small form with one button; hidden fields only. */
export function buttonForm(
	path: string,
	label: string,
	fields: Readonly<Record<string, string>> = {},
	look: "" | "primary" = "",
): SafeHtml {
	return html`<form class="desk-actions" method="post" action="${path}">${Object.entries(
		fields,
	).map(
		([name, value]) =>
			html`<input type="hidden" name="${name}" value="${value}">`,
	)}<button type="submit"${look === "" ? "" : html` class="btn-primary"`}>${label}</button></form>`;
}

function state(row: BoardRow): SafeHtml {
	switch (row.state) {
		case "simulated":
			return simulatedPill();
		case "owner_task":
			return pill("task made for you", "mint");
		case "inbound":
			return pill("answered on a call", "mint");
		case "waiting":
			return stack(
				pill("waiting", "neutral"),
				`waiting for: ${ownerSentence(row.waiting_for ?? "unknown")}`,
			);
	}
}

/** Sentences a service writes, in the page's words. */
const STORED_OUTCOMES: Readonly<Record<string, string>> = {
	"simulated, not sent": SIMULATED_LABEL,
};
const STORED_NOTES: Readonly<Record<string, string>> = {
	"Answered on the call; the engine sends nothing for it.":
		"Answered on the call; it makes no message.",
	"Sends nothing: the follow-up is a task for the owner.":
		"Makes no message: it is a task for you.",
};

function last(row: BoardRow, fmt: Formatter): SafeHtml | string {
	if (row.last === null) return "-";
	const { at, outcome, reason } = row.last;
	const when = at === null ? "now, if it ran" : fmt.time(at);
	const decided = STORED_OUTCOMES[outcome] ?? words(outcome);
	return stack(
		reason === null ? decided : `${decided}: ${ownerSentence(reason)}`,
		when,
	);
}

function evidence(row: BoardRow): SafeHtml | string {
	const parts: SafeHtml[] = [];
	if (row.outbox_id !== null)
		parts.push(
			html`<a href="/follow-ups/outbox/${row.outbox_id}">message</a> ${simulatedPill()}`,
		);
	if (row.call_id !== null)
		parts.push(html`<a href="/calls/${row.call_id}">call</a>`);
	if (row.task_id !== null) parts.push(html`<a href="/tasks">task</a>`);
	if (parts.length === 0)
		return row.sent_under === null
			? "none"
			: `none of its own; sent together with number ${row.sent_under}`;
	return html`${parts.map((part, i) => html`${i === 0 ? "" : " "}${part}`)}`;
}

/** The 30 functions. A function is shown as working only with a row or a call behind it. */
export function functionsPage(
	rows: readonly BoardRow[],
	fmt: Formatter,
): SafeHtml {
	const count = (s: BoardRow["state"]) =>
		rows.filter((row) => row.state === s).length;
	return page({
		title: "Automatic messages",
		active: "/functions",
		fmt,
		body: html`${pagehead({
			title: "Automatic messages",
			lede: `Each message is off until you turn it on. ${count("simulated")} made, ${count("inbound")} answered on a call, ${count("owner_task")} passed to you as a task, ${count("waiting")} waiting.`,
		})}${deliveryNote()}${table(
			"Automatic messages",
			[
				col("No.", "num"),
				col("Message", "name"),
				col("State", "wide"),
				col("Switch", "status"),
				col("Last decision", "wide"),
				col("What it made", "wide"),
				col("Try it", "status"),
			],
			rows.map((row) => ({
				cells: [
					row.number,
					row.note === null
						? row.name
						: stack(
								row.name,
								STORED_NOTES[row.note] ?? ownerSentence(row.note),
							),
					state(row),
					html`${row.switch_on ? "on" : "off"}${buttonForm(
						`/functions/${row.number}/switch`,
						row.switch_on ? "Turn off" : "Turn on",
						{ enabled: row.switch_on ? "off" : "on" },
					)}`,
					last(row, fmt),
					evidence(row),
					row.can_simulate
						? buttonForm(`/functions/${row.number}/simulate`, "Make it now")
						: "place a test call",
				],
			})),
		)}`,
	});
}
