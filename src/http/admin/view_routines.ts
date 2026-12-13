import { whenWords } from "../../domain/recurring/read_back.js";
import {
	ATTENTION_WORDS,
	type Proposal,
	type RoutineView,
	type RunView,
	routineAttention,
} from "../../services/recurring/routines.js";
import {
	block,
	col,
	emptyState,
	pagehead,
	pill,
	said,
	table,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * Routines on the computer (D-156): the list, one routine's runs, and adding one by a sentence with
 * the read-back to confirm. The words are read by code; the page never guesses a day or a time.
 */

const RUN_WORDS: Readonly<Record<string, string>> = {
	due: "Waiting to run",
	running: "Running",
	waiting_approval: "Waiting for your approval",
	done: "Done",
	failed: "Could not finish",
	stopped: "Stopped",
	cancelled: "Called off",
};

function runPill(state: string): SafeHtml {
	const tone =
		state === "done"
			? "mint"
			: state === "failed"
				? "danger"
				: state === "waiting_approval"
					? "copper"
					: "neutral";
	return pill(RUN_WORDS[state] ?? state, tone);
}

/** The schedule in code's words, the instruction set apart as the owner's own. */
const routineWords = (r: {
	schedule: RoutineView["schedule"];
	timezone: string;
	instruction: string;
}): SafeHtml =>
	html`${whenWords(r.schedule, r.timezone)}: ${said(r.instruction)}.`;

const stateWords = (r: RoutineView) =>
	r.state === "active" ? pill("On", "mint") : pill("Paused");

function buttons(r: RoutineView): SafeHtml {
	const one = (action: string, shown: string, cls = "") =>
		html`<form method="post" action="/routines/${r.id}/${action}"><button type="submit"${cls === "" ? "" : html` class="${cls}"`}>${shown}</button></form>`;
	return html`<div class="desk-actions">${r.state === "active" ? one("pause", "Pause") : one("resume", "Turn back on")}${one("run", "Run now")}${one("delete", "Delete", "btn-danger")}</div>`;
}

function lastWords(r: RoutineView, fmt: Formatter): SafeHtml | string {
	const last = r.last_run;
	if (last === null) return "Hasn't run yet";
	return html`${runPill(last.state)} ${fmt.timeInText(last.finished_at ?? last.created_at)}`;
}

/** The add form, and what the owner is asked when it was read. */
function addForm(proposed: AddState | undefined): SafeHtml {
	const words = proposed?.words ?? "";
	const form = html`<form class="desk-actions" method="post" action="/routines/propose"><label class="field"><span>Say it once, in a sentence</span><input name="words" value="${words}" maxlength="600" required placeholder="every Monday at 8, check unpaid invoices and tell me"></label><button type="submit" class="btn-primary">Read it</button></form>`;
	if (proposed === undefined) return form;
	if ("question" in proposed && proposed.proposal === undefined)
		return html`${form}<p class="hint" role="alert">${proposed.question}</p>`;
	const p = proposed.proposal as Proposal;
	return html`${form}<div class="desk-card" role="group" aria-label="Confirm the routine"><p><b>${routineWords(p)} Save?</b></p>
<form class="desk-actions" method="post" action="/routines/save"><input type="hidden" name="schedule" value="${JSON.stringify(p.schedule)}"><input type="hidden" name="instruction" value="${p.instruction}"><input type="hidden" name="read_back_sha256" value="${p.read_back_sha256}"><button type="submit" class="btn-primary">Save</button> <a class="btn" href="/routines">Cancel</a></form></div>`;
}

export type AddState =
	| { words: string; question: string; proposal?: undefined }
	| { words: string; proposal: Proposal };

export function routinesPage(
	view: {
		readonly rows: readonly RoutineView[];
		readonly now: Date;
		readonly adding?: AddState;
	},
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Routines",
		active: "/routines",
		fmt,
		body: html`${pagehead({
			title: "Routines",
			lede: "Say it once; it's done on its schedule. Each run is a task for your assistant: what it would send to a customer, and any payment, waits for your approval first, like every other task.",
		})}
${block("Add a routine", addForm(view.adding), "Read on this computer; you confirm the words before it is saved")}
${block(
	"Your routines",
	view.rows.length === 0
		? emptyState(
				"Your routines",
				"None yet. Add one above, ask your assistant, or use Routines on your phone.",
			)
		: html`<ul class="desk-list">${view.rows.map((r) => {
				const attention = routineAttention(r, view.now);
				return html`<li class="desk-card"><p>${stateWords(r)} <a href="/routines/${r.id}"><b>${routineWords(r)}</b></a></p>
<p class="hint">${r.next_run_at === null ? "Not scheduled while paused" : html`Next: ${fmt.timeInText(r.next_run_at)}`} · Last: ${lastWords(r, fmt)}</p>
${attention === null ? "" : html`<p class="hint" role="status">${ATTENTION_WORDS[attention]}</p>`}
${buttons(r)}</li>`;
			})}</ul>`,
)}`,
	});
}

export function routinePage(
	view: {
		readonly routine: RoutineView;
		readonly runs: readonly RunView[];
		readonly now: Date;
	},
	fmt: Formatter,
): SafeHtml {
	const r = view.routine;
	const attention = routineAttention(r, view.now);
	return page({
		title: "Routine",
		active: "/routines",
		fmt,
		body: html`${pagehead({ title: "Routine", tags: stateWords(r), lede: routineWords(r) })}
${attention === null ? "" : html`<p class="hint" role="status">${ATTENTION_WORDS[attention]}</p>`}
<p class="hint">${r.next_run_at === null ? "Not scheduled while paused" : html`Next run: ${fmt.timeInText(r.next_run_at)}`}</p>
${buttons(r)}
${block(
	"Runs",
	table(
		"Runs",
		[
			col("When", "time"),
			col("How", "label"),
			col("State", "status"),
			col("Result", "wide"),
		],
		view.runs.map((run) => ({
			cells: [
				fmt.time(run.started_at ?? run.created_at),
				run.trigger === "run_now"
					? "Run now"
					: run.missed > 0
						? `On schedule, late (${run.missed} missed while the computer was off, not repeated)`
						: "On schedule",
				runPill(run.state),
				run.result === null ? "-" : said(run.result),
			],
		})),
		"It hasn't run yet.",
	),
	"Newest first",
)}
<p class="page-links"><a class="btn" href="/routines">All routines</a></p>`,
	});
}
