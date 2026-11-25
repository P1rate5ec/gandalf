import type { AssistantView } from "../../services/owner_day/assistant_view.js";
import {
	block,
	col,
	details,
	label,
	note,
	pagehead,
	said,
	statusPill,
	table,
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
		title: "Activity",
		active: "/assistant",
		fmt,
		body: html`${pagehead({
			title: "Activity",
			lede: html`Tasks, steps and what waits for an answer. Answers are given on your own page on this computer: <a href="/assistant/open">open it</a>.`,
		})}${view.approvals.length === 0 ? "" : note(`${view.approvals.length} waiting for your answer.`)}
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
				label(a.action),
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
				label(t.source),
				said(t.request),
				t.final_text === null
					? t.error_code === null
						? "-"
						: label(t.error_code)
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
			cells: [fmt.time(s.next_at), label(s.kind), said(s.text)],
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
				cells: [fmt.exact(h.at), label(h.tool), label(h.outcome) || "-"],
			})),
		),
		"The last 50 things it did",
	)}`,
)}`,
	});
}
