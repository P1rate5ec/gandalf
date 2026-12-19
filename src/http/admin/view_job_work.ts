import {
	durationWords,
	stretchSeconds,
	wallMinute,
} from "../../domain/jobs/work.js";
import type { JobChecklist } from "../../services/office/job_checklists.js";
import type { JobTime, TimeEntry } from "../../services/office/job_time.js";
import type { JobRow } from "../../services/office/job_views.js";
import {
	block,
	col,
	links,
	pagehead,
	pill,
	said,
	table,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { jobTitle } from "./view_jobs.js";
import { officeButton, officeForm } from "./view_office_common.js";

/*
 * The job page's checklist and time (lane jobsched, D-185, D-186). The owner's own records: never
 * shown to a customer. Times are kept in UTC; here they are shown, and typed, in the business's
 * zone (the page's footer names it).
 */

function checklistBlock(job: JobRow, list: JobChecklist): SafeHtml {
	const { items } = list;
	const done = items.filter((i) => i.done_at !== null).length;
	// The job's service as the jobs list names it (jobName), mid-sentence: the program's name for a
	// configured service, in the owner's words and never sentence-cased (list.job_type is the same
	// column, jobs.service_id).
	const type = job.service_id === null ? null : words(job.service_id);
	const have = new Set(items.map((i) => i.label.trim().toLowerCase()));
	const toAdd =
		list.template?.labels.filter((l) => !have.has(l.trim().toLowerCase()))
			.length ?? 0;
	const hidden = (item_id: string) => ({ job_id: job.id, item_id });
	return block(
		"Checklist",
		html`${
			items.length === 0
				? ""
				: html`<p class="lede">${done} of ${items.length} done</p>`
		}${table(
			"Checklist",
			[col("Line", "text"), col("State", "status"), col("", "flags")],
			items.map((item, at) => ({
				cells: [
					said(item.label),
					item.done_at === null ? pill("Open") : pill("Done", "mint"),
					html`${
						item.done_at === null
							? officeButton("job-checklist-tick", "Done", {
									...hidden(item.id),
									done: "yes",
								})
							: officeButton("job-checklist-tick", "Not done after all", {
									...hidden(item.id),
									done: "no",
								})
					}${at === 0 ? "" : officeButton("job-checklist-move", "Up", { ...hidden(item.id), direction: "up" })}${at === items.length - 1 ? "" : officeButton("job-checklist-move", "Down", { ...hidden(item.id), direction: "down" })}${officeButton("job-checklist-remove", "Remove", hidden(item.id))}`,
				],
			})),
			"No lines yet.",
		)}${officeForm("job-checklist-add", "Add the line", [["label", "new line"]], { job_id: job.id })}${
			type !== null && toAdd > 0
				? officeButton(
						"job-checklist-template-apply",
						`Add the ${toAdd} ${toAdd === 1 ? "line" : "lines"} saved for ${type} jobs`,
						{ job_id: job.id },
					)
				: ""
		}${
			type !== null && items.length > 0
				? officeButton(
						"job-checklist-template-save",
						`Save these lines for every ${type} job`,
						{ job_id: job.id },
					)
				: ""
		}`,
		"Your own list for this job. A customer never sees it.",
	);
}

function timeBlock(job: JobRow, time: JobTime, fmt: Formatter): SafeHtml {
	const state =
		time.running !== null
			? html`<p class="lede">The clock is running since ${fmt.timeInText(time.running.started_at)}. Total so far, without it: ${durationWords(time.total_seconds)}.</p>${officeButton("job-clock-out", "Clock out", { job_id: job.id }, "primary")}`
			: html`<p class="lede">Total: ${durationWords(time.total_seconds)}.</p>${
					time.running_elsewhere === null
						? officeButton(
								"job-clock-in",
								"Clock in",
								{ job_id: job.id },
								"primary",
							)
						: html`<p class="note note-neutral">The clock is running on <a href="/jobs/${time.running_elsewhere.job_id}">another job</a>. Clock out there first.</p>`
				}`;
	return block(
		"Time on this job",
		html`${state}${table(
			"Time recorded",
			[
				col("Started", "time"),
				col("Ended", "time"),
				col("Length", "num"),
				col("Marked", "flags"),
				col("", "flags"),
			],
			time.entries.map((e) => ({
				cells: [
					fmt.time(e.started_at),
					e.ended_at === null ? "Running" : fmt.time(e.ended_at),
					durationOf(e),
					e.edited ? pill("Corrected", "flag") : "-",
					html`<a href="/time-entries/${e.id}">Correct</a>`,
				],
			})),
			"No time recorded yet.",
		)}`,
		"Your own time only: there is no crew list yet. Each change is kept in the record of changes.",
	);
}

const durationOf = (e: TimeEntry): string => {
	const seconds = stretchSeconds(e);
	return seconds === null ? "-" : durationWords(seconds);
};

/** What the job page adds below its invoices: the checklist, then the time. */
export const jobWork = (
	job: JobRow,
	list: JobChecklist,
	time: JobTime,
	fmt: Formatter,
): SafeHtml => html`${checklistBlock(job, list)}
${timeBlock(job, time, fmt)}`;

/** The page where the owner corrects one entry's times, or removes it. */
export function timeEntryPage(
	job: JobRow,
	entry: TimeEntry,
	fmt: Formatter,
): SafeHtml {
	const seen = { job_id: job.id, entry_id: entry.id };
	const example = "2030-01-31 08:30";
	return page({
		title: "Correct the time",
		active: "/jobs",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: html`Correct the time: ${jobTitle(job)}`,
			lede: html`Type the day and the time as your clock showed it, like ${example}. What stood before is kept in the record of changes.`,
		})}
${officeForm(
	"job-time-edit",
	"Save the times",
	[
		[
			"started",
			"started",
			wallMinute(entry.started_at, fmt.timezone),
			undefined,
			example,
		],
		...(entry.ended_at === null
			? []
			: ([
					[
						"ended",
						"ended",
						wallMinute(entry.ended_at, fmt.timezone),
						undefined,
						example,
					],
				] as const)),
	],
	seen,
)}
${entry.ended_at === null ? html`<p class="note note-neutral">Its clock is still running: clock out on the job page to set the end.</p>` : ""}
${block("Remove it", officeButton("job-time-remove", "Remove this time from the job", seen), "It leaves the job's total. The record of changes keeps it.")}
${links([`/jobs/${job.id}`, "Back to the job"])}`,
	});
}
