import type { AssistantView } from "../../services/owner_day/assistant_view.js";
import {
	block,
	col,
	details,
	note,
	pagehead,
	said,
	statusPill,
	table,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/** The owner's assistant, to look at. No control: answers are given on the owner's server. */
export function assistantPage(view: AssistantView, fmt: Formatter): SafeHtml {
	const titles = new Map(
		view.tasks.map((task) => [task.id, task.request.slice(0, 80)]),
	);
	return page({
		title: "Assistant",
		active: "/assistant",
		fmt,
		body: html`${pagehead({
			title: "What the assistant did",
			lede: html`Tasks, steps and what waits for an answer. Answers are given on the owner's own page on this computer: <a href="/assistant/open">open it</a>.`,
		})}${view.approvals.length === 0 ? "" : note(`${view.approvals.length} waiting for the owner's answer.`)}
${block(
	"Waiting for an answer",
	table(
		"Waiting approvals",
		[
			col("Asked", "time"),
			col("Action", "label"),
			col("What", "wide"),
			col("Until", "time"),
		],
		view.approvals.map((a) => ({
			cells: [
				fmt.time(a.created_at),
				words(a.action),
				said(a.summary),
				fmt.time(a.expires_at),
			],
		})),
		"Nothing is waiting.",
	),
)}
${block(
	"Tasks",
	table(
		"Tasks",
		[
			col("Started", "time"),
			col("State", "status"),
			col("From", "label"),
			col("Asked", "wide"),
			col("Answer", "wide"),
		],
		view.tasks.map((t) => ({
			cells: [
				fmt.time(t.created_at),
				statusPill(t.state),
				words(t.source),
				said(t.request),
				t.final_text === null
					? t.error_code === null
						? "-"
						: words(t.error_code)
					: said(t.final_text),
			],
		})),
	),
)}
${block(
	"Reminders and standing tasks",
	table(
		"Reminders and standing tasks",
		[col("Next", "time"), col("Kind", "label"), col("What", "wide")],
		view.schedules.map((s) => ({
			cells: [fmt.time(s.next_at), words(s.kind), said(s.text)],
		})),
	),
)}
${details(
	"Details",
	html`${block(
		"Used for each task",
		table(
			"Used for each task",
			[
				col("Started", "time"),
				col("Asked", "wide"),
				col("Turns", "num"),
				col("Tokens", "num"),
			],
			view.tasks.map((t) => ({
				cells: [fmt.exact(t.created_at), said(t.request), t.turns, t.tokens],
			})),
		),
	)}${block(
		"Steps",
		table(
			"Steps",
			[
				col("Started", "time"),
				col("State", "status"),
				col("Agent", "name"),
				col("Task", "wide"),
			],
			view.runs.map((r) => ({
				cells: [
					fmt.exact(r.created_at),
					statusPill(r.state),
					r.title,
					said(titles.get(r.task_id)),
				],
			})),
		),
	)}${block(
		"History",
		table(
			"History",
			[col("When", "time"), col("Tool", "label"), col("Outcome", "label")],
			view.history.map((h) => ({
				cells: [fmt.exact(h.at), words(h.tool), words(h.outcome) || "-"],
			})),
		),
		"the last 50 things it did",
	)}`,
)}`,
	});
}
