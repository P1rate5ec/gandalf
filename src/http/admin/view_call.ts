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

/** Who the call is with, as far as the record goes. Nothing here is called confirmed. */
function who(view: CallView, fmt: Formatter): SafeHtml {
	const { call } = view;
	const contact =
		call.contactId === null
			? "nobody linked"
			: html`<a href="/contacts/${call.contactId}">${view.contact_name === null || view.contact_name === "" ? "name not on file" : said(view.contact_name)}</a>`;
	return html`<section id="who" class="panel side-card" aria-label="Who"><h2>Who</h2>
<dl class="facts">
<dt>On file as</dt><dd>${contact}</dd>
<dt>Called from</dt><dd>${call.fromE164 === null ? "unknown" : html`<span class="mono">${call.fromE164}</span>`}<span class="cell-sub">The number the call came from. It does not prove who called.</span></dd>
<dt>When</dt><dd class="when">${fmt.time(call.startedAt)}</dd>
</dl>
</section>`;
}

type Turn = CallView["turns"][number];

const SPEAKERS: Readonly<Record<string, readonly [cls: string, name: string]>> =
	{
		caller: ["turn-caller", "Caller"],
		assistant: ["turn-assistant", "Receptionist"],
	};

const isWords = (t: Turn): boolean =>
	t.kind === "speech" && Object.hasOwn(SPEAKERS, t.role);

/** What was said: the caller on grey, the receptionist outlined. Everything else is in Details. */
function bubble(t: Turn): SafeHtml {
	const [cls, name] = SPEAKERS[t.role] ?? ["", ""];
	return html`<li class="turn ${cls}">
<div class="turn-head"><b>${name}</b>${t.wasInterrupted ? statusPill("interrupted") : ""}${notConfirmedHeard(t.metrics) ? pill("may not have been heard", "neutral") : ""}</div>
<p><span class="said">${t.text}</span></p>
</li>`;
}

function transcript(view: CallView): SafeHtml {
	const words = view.turns.filter(isWords);
	return html`<section id="transcript" class="call-thread" aria-label="What was said"><div class="block-head"><h2>What was said</h2></div>
${words.length === 0 ? emptyState("What was said", "No words on record.", "calls") : html`<div class="panel thread-panel"><ol class="transcript">${words.map(bubble)}</ol></div>`}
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
	const tags = html`${call.urgent ? pill("urgent", "danger") : ""}${flags({ is_seeded: call.isSeeded, is_simulated: call.isSimulated })}`;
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
