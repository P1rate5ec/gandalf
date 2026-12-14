import { starsWords } from "../../domain/reviews/index.js";
import type {
	ReviewsSummary,
	ReviewView,
} from "../../services/reviews/views.js";
import {
	block,
	details,
	emptyState,
	pagehead,
	pill,
	said,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * Google reviews on the computer (D-167): the summary, each review newest first with the reply that
 * waits for the owner's yes, his own words, and a low rating he has not looked at. A yes posts the
 * exact words shown (their SHA-256 goes with the form); nothing is ever posted by itself.
 */

export interface ReviewsPageView {
	readonly summary: ReviewsSummary;
	readonly reviews: readonly ReviewView[];
	readonly connection: {
		readonly state: string;
		readonly can_reply: boolean;
		readonly business: string | null;
	};
	readonly reachable: boolean;
}

const average = (tenths: number | null): string =>
	tenths === null
		? "no rating yet"
		: `${Math.floor(tenths / 10)}.${tenths % 10} stars`;

function stars(rating: number | null): SafeHtml {
	if (rating === null) return html`<span class="hint">No stars</span>`;
	return html`<span role="img" aria-label="${starsWords(rating)}">${"★".repeat(rating)}${"☆".repeat(5 - rating)}</span>`;
}

function waitingForm(r: ReviewView, canReply: boolean): SafeHtml {
	const w = r.waiting;
	if (w === null)
		return html`<form class="desk-actions" method="post" action="/reviews/${r.id}/write"><button type="submit">Write a reply for me</button></form>`;
	return html`<div class="desk-card" role="group" aria-label="Reply waiting for your yes">
<p><b>Reply waiting for your yes</b>${w.written_by === "owner" ? " (your words)" : w.styled ? " (in your style)" : ""}</p>
<p class="pre-line">${said(w.comment)}</p>
<form class="desk-actions" method="post" action="/reviews/replies/${w.id}"><input type="hidden" name="shown_sha256" value="${w.comment_sha256}">
<button type="submit" name="answer" value="approve" class="btn-primary"${canReply ? "" : " disabled"}>Post on Google</button>
<button type="submit" name="answer" value="decline">No</button></form>
${canReply ? "" : html`<p class="hint">Posting needs Google reviews on, with "Post replies you approve" turned on.</p>${details("How to turn it on", html`<p>Run on this computer: <code>pnpm connect google_business</code></p>`)}`}
<form method="post" action="/reviews/${r.id}/reply"><input type="hidden" name="replacing_id" value="${w.id}"><input type="hidden" name="shown_sha256" value="${w.comment_sha256}">
<label class="field"><span>Change the words</span><textarea name="text" rows="4" maxlength="4096" required>${w.comment}</textarea></label>
<button type="submit">Save my words</button></form></div>`;
}

function reviewItem(
	r: ReviewView,
	view: ReviewsPageView,
	fmt: Formatter,
): SafeHtml {
	return html`<li class="desk-card${r.needs_you ? " is-urgent" : ""}">
<p>${stars(r.rating)} <b>${r.reviewer ?? "A reviewer"}</b> · ${fmt.timeInText(r.written_at)}${r.needs_you ? html` ${pill("Low rating: needs you", "danger")}` : ""}</p>
<p>${said(r.comment)}</p>
${r.reply === null ? html`<p class="hint">No reply on Google yet.</p>` : html`<p class="hint">Reply on Google${r.reply.state === null ? "" : ` (${r.reply.state.toLowerCase()})`}: ${said(r.reply.comment)}</p>`}
${r.needs_you ? html`<form class="desk-actions" method="post" action="/reviews/${r.id}/seen"><button type="submit">I've seen it</button></form>` : ""}
${waitingForm(r, view.connection.can_reply && view.reachable)}</li>`;
}

export function reviewsPage(view: ReviewsPageView, fmt: Formatter): SafeHtml {
	const s = view.summary;
	return page({
		title: "Reviews",
		active: "/reviews",
		fmt,
		body: html`${pagehead({
			title: "Google reviews",
			lede: "Read from your Google Business Profile while Google reviews is on. Every reply waits for your yes to its exact words; Gandalf never replies by itself.",
		})}
<p class="hint" role="status">${
			view.connection.state === "not_connected"
				? "Google reviews is not connected."
				: `Google reviews is ${view.connection.state.replace("_", " ")}${view.connection.business === null ? ", no business picked yet" : `, ${view.connection.business}`}.`
		}</p>${
			view.connection.state === "not_connected"
				? details(
						"How to connect it",
						html`<p>Run on this computer: <code>pnpm connect google_business</code></p>`,
					)
				: view.connection.business === null
					? details(
							"How to pick the business",
							html`<p>Run on this computer: <code>pnpm connect locations</code></p>`,
						)
					: ""
		}
${block(
	"Summary",
	html`<p>${s.total} review${s.total === 1 ? "" : "s"}, ${average(s.average_tenths)}. ${s.low_waiting} low rating${s.low_waiting === 1 ? "" : "s"} for you to see; ${s.replies_waiting} repl${s.replies_waiting === 1 ? "y waits" : "ies wait"} for your yes; ${s.unanswered} without a reply on Google.</p>${s.last_read_at === null ? "" : html`<p class="hint">Last read ${fmt.timeInText(s.last_read_at)}.</p>`}`,
)}
${block(
	"Reviews",
	view.reviews.length === 0
		? emptyState(
				"Reviews",
				"None read yet. Turn Google reviews on in Connections, then Read now.",
			)
		: html`<ul class="desk-list">${view.reviews.map((r) => reviewItem(r, view, fmt))}</ul>`,
	"Newest first",
)}`,
	});
}
