import type { ProposalRow } from "../../services/owner_day/facts.js";
import type { UnansweredRow } from "../../services/owner_day/unanswered.js";
import {
	block,
	col,
	emptyState,
	pagehead,
	said,
	table,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/** The topic an answer would be saved under; a product has none. */
function topicFor(row: UnansweredRow): string {
	if (row.kind === "fact") return row.label;
	if (row.kind === "service") return "services";
	if (row.kind === "area") return "service_area";
	return "";
}

const ASKED: Readonly<Record<string, string>> = {
	fact: "asked about",
	service: "work asked for",
	area: "place asked for",
	product: "product asked for",
};

/**
 * Questions nobody could answer, and a form that proposes an answer. A proposal changes
 * nothing: it is confirmed by voice or text on the owner's server, or with the onboard command.
 */
export function unansweredPage(
	view: {
		readonly rows: readonly UnansweredRow[];
		readonly proposals: readonly ProposalRow[];
		/** What the receptionist says for a topic now. */
		readonly current: (topic: string) => string | undefined;
	},
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Unanswered",
		active: "/unanswered",
		fmt,
		body: html`${pagehead({
			title: "Questions nobody could answer",
			lede: "What callers asked that the receptionist has no answer to. An answer written here is a proposal: it is used only after you confirm it with your assistant and the receptionist has restarted.",
		})}
<form class="desk-actions" method="post" action="/unanswered/look"><button type="submit">Look for new ones</button></form>
${block(
	"Open questions",
	view.rows.length === 0
		? emptyState("Open questions", "None.")
		: html`<ul class="desk-list">${view.rows.map((row) => {
				const topic = topicFor(row);
				const now = topic === "" ? undefined : view.current(topic);
				return html`<li class="desk-card"><p><b>${row.kind === "fact" ? words(row.label) : said(row.label)}</b></p>
<p class="hint">${ASKED[row.kind] ?? row.kind}, ${row.count} ${row.count === 1 ? "time" : "times"}, last ${fmt.timeInText(row.last_at)}${row.example_call_id === null ? "" : html` · <a href="/calls/${row.example_call_id}">an example call</a>`}</p>
${now === undefined ? "" : html`<p class="hint">Said now: ${said(now)}</p>`}
${row.proposal_id === null ? "" : html`<p class="hint">An answer is proposed.</p>`}
<form class="desk-actions" method="post" action="/unanswered/propose"><input type="hidden" name="unanswered_id" value="${row.id}"><input name="topic" value="${topic}" aria-label="Topic" maxlength="40" required><input name="answer" value="${row.kind === "fact" ? "" : (now ?? "")}" aria-label="Answer, as the receptionist may say it" maxlength="600" required><button type="submit" class="btn-primary">Propose</button></form></li>`;
			})}</ul>`,
	"most asked first",
)}
${block(
	"Proposed answers",
	table(
		"Proposed answers",
		[
			col("When", "time"),
			col("About", "label"),
			col("Value", "wide"),
			col("In whose words", "wide"),
		],
		view.proposals.map((p) => ({
			cells: [
				fmt.time(p.createdAt),
				words(p.path),
				said(p.valueJson),
				said(p.words),
			],
		})),
		"None is waiting.",
	),
	"confirmed with the assistant, never here",
)}`,
	});
}
