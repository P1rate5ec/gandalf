import { mayBeCard } from "../../domain/call_note/strip.js";
import type { CallView } from "../../services/inspection.js";
import type { LeadPhoto } from "../../services/website/photos.js";
import {
	block,
	emptyState,
	flags,
	pagehead,
	pill,
	said,
	statusPill,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { icon } from "./icons.js";
import { page } from "./layout.js";
import { callDetails, notConfirmedHeard } from "./view_call_details.js";
import { callNote } from "./view_call_note.js";
import { isWords, SPEAKERS, type Turn } from "./view_call_words.js";

/**
 * The caller ID: hidden when the note's one screening hid it (RD-2 rule G, R2-2), or when the note
 * could not be built (null: that screening is not known, so fail closed; finding 9), and with the
 * call page's own single-number check (D-116, D-124 C-6) beside it.
 */
function calledFrom(
	from: string | null,
	note: CallView["note"],
): SafeHtml | string {
	if (from === null) return "Unknown";
	if (
		note === null ||
		(note.state === "note" && note.line_hidden) ||
		mayBeCard(from)
	)
		return "a number not shown (it may be a card number)";
	return html`<span class="mono">${from}</span>`;
}

/** Who the call is with, as far as the record goes. Nothing here is called confirmed. */
function who(view: CallView, fmt: Formatter): SafeHtml {
	const { call } = view;
	const contact =
		call.contactId === null
			? "Nobody linked"
			: html`<a href="/contacts/${call.contactId}">${view.contact_name === null || view.contact_name === "" ? "Name not on file" : said(view.contact_name)}</a>`;
	return html`<section id="who" class="panel side-card" aria-label="Who"><h2>Who</h2>
<dl class="facts">
<dt>On file as</dt><dd>${contact}</dd>
<dt>Called from</dt><dd>${calledFrom(call.fromE164, view.note)}<span class="cell-sub">The number the call came from. It does not prove who called.</span></dd>
<dt>When</dt><dd class="when">${fmt.time(call.startedAt)}</dd>
</dl>
</section>`;
}

/** What was said: the caller on grey, the receptionist outlined. Everything else is in Details. */
function bubble(t: Turn): SafeHtml {
	const [cls, name] = SPEAKERS[t.role] ?? ["", ""];
	return html`<li class="turn ${cls}">
<div class="turn-head"><b>${name}</b>${t.wasInterrupted ? statusPill("interrupted") : ""}${notConfirmedHeard(t.metrics) ? pill("May not have been heard", "neutral") : ""}</div>
<p>${said(t.text)}</p>
</li>`;
}

function transcript(view: CallView): SafeHtml {
	const words = view.turns.filter(isWords);
	return html`<section id="transcript" class="call-thread" aria-label="What was said"><div class="block-head"><h2>What was said</h2></div>
${words.length === 0 ? emptyState("What was said", "No words on record.") : html`<div class="panel thread-panel"><ol class="transcript">${words.map(bubble)}</ol></div>`}
</section>`;
}

/** Photos sent with the request, each a link: a photo opens on its own, never inside a page. */
function photosBlock(photos: readonly LeadPhoto[]): SafeHtml {
	if (photos.length === 0) return html``;
	return block(
		"Photos",
		html`<ul class="panel photo-list">${photos.map(
			(photo, i) =>
				html`<li><a href="/photos/${photo.id}">${`Photo ${i + 1}`}</a> ${`${photo.media_type}, ${Math.ceil(photo.bytes / 1024)} KB`}</li>`,
		)}</ul>`,
	);
}

export function callPage(
	view: CallView,
	fmt: Formatter,
	photos: readonly LeadPhoto[] = [],
): SafeHtml {
	const { call } = view;
	const tags = html`${call.urgent ? pill("Urgent", "danger") : ""}${flags({ is_seeded: call.isSeeded, is_simulated: call.isSimulated })}`;
	return page({
		title: "Call",
		active: "/calls",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: html`Call <span class="h1-meta">${fmt.time(call.startedAt)}</span>`,
			tags,
		})}
<div class="call-top">
${callNote(view, fmt)}
${who(view, fmt)}
</div>
${transcript(view)}
${photosBlock(photos)}
${callDetails(view, fmt)}`,
	});
}

export function messagePage(
	fmt: Formatter,
	title: string,
	message: string,
): SafeHtml {
	return page({
		title,
		active: "",
		fmt,
		body: html`<div class="message panel">
<span class="message-mark">${icon(title === "Error" ? "alert" : "compass", 28)}</span>
<h1>${title}</h1>
<p class="lede">${message}</p>
<p class="message-actions"><a href="/" class="btn btn-primary">Back to Home</a><a href="/calls" class="btn btn-ghost">Calls</a></p>
</div>`,
	});
}
