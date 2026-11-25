import {
	ownerSentence,
	sentenceCase,
} from "../../domain/design/owner_words.js";
import type { ProposalRow } from "../../services/owner_day/facts.js";
import type { UnansweredRow } from "../../services/owner_day/unanswered.js";
import {
	block,
	col,
	emptyState,
	label,
	pagehead,
	said,
	table,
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
	fact: "Asked about",
	service: "Work asked for",
	area: "Place asked for",
	product: "Product asked for",
};

/** What was proposed, as stored: the answer itself where there is one, else each part by name. */
function proposed(valueJson: string): SafeHtml | string {
	let value: unknown;
	try {
		value = JSON.parse(valueJson);
	} catch {
		return "Cannot be read";
	}
	if (typeof value === "object" && value !== null) {
		const { answer } = value as { answer?: unknown };
		if (typeof answer === "string") return said(answer);
		const parts = Object.entries(value)
			.map(([name, part]) => `${name}: ${partWords(part)}`)
			.join("; ");
		return said(parts);
	}
	return typeof value === "string" ? said(value) : String(value);
}

/** The topic as it was named, or a place in the business file in our words for it. */
function about(path: string): SafeHtml | string {
	const topic = /^topics\.(.+)$/.exec(path)?.[1];
	return topic === undefined
		? sentenceCase(ownerSentence(path))
		: html`Your answer about ${said(topic)}`;
}

/** Part of a proposed value, flat: "Monday: 08:00, 17:00". */
function partWords(part: unknown): string {
	if (part === null || part === undefined) return "-";
	if (Array.isArray(part)) return part.map(partWords).join(", ");
	if (typeof part === "object")
		return Object.entries(part)
			.map(([name, inner]) => `${name} ${partWords(inner)}`)
			.join(", ");
	return String(part);
}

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
		title: "Unanswered questions",
		active: "/unanswered",
		fmt,
		body: html`${pagehead({
			title: "Unanswered questions",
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
				return html`<li class="desk-card"><p><b>${row.kind === "fact" ? label(row.label) : said(row.label)}</b></p>
<p class="hint">${ASKED[row.kind] ?? label(row.kind)}, ${row.count} ${row.count === 1 ? "time" : "times"}, last ${fmt.timeInText(row.last_at)}${row.example_call_id === null ? "" : html` · <a href="/calls/${row.example_call_id}">an example call</a>`}</p>
${now === undefined ? "" : html`<p class="hint">Said now: ${said(now)}</p>`}
${row.proposal_id === null ? "" : html`<p class="hint">An answer is proposed.</p>`}
<form class="desk-actions" method="post" action="/unanswered/propose"><input type="hidden" name="unanswered_id" value="${row.id}"><label class="field"><span>Topic</span><input name="topic" value="${topic}" maxlength="40" required></label><label class="field"><span>Answer, as the receptionist may say it</span><input name="answer" value="${row.kind === "fact" ? "" : (now ?? "")}" maxlength="600" required></label><button type="submit" class="btn-primary">Propose</button></form></li>`;
			})}</ul>`,
	"Most asked first",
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
				about(p.path),
				proposed(p.valueJson),
				said(p.words),
			],
		})),
		"None is waiting.",
	),
	"Confirmed with the assistant, never here",
)}`,
	});
}
