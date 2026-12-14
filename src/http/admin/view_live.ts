import {
	LIVE_WORDS,
	type LiveCallSummary,
	type LiveCallView,
	type LiveRequestView,
} from "../../services/office/live_feed.js";
import { block, emptyState, pagehead, pill, said } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * Live now (D-165): the calls and chats the receptionist is in, their words so far, what the
 * caller seems to want, and the owner's word into them. The page does not refresh by itself (the
 * pages run no script); "Refresh" reads it again. Every button is a same-origin POST that ends in a
 * redirect back here, or a page that says what was refused.
 */

const CHANNEL_WORDS: Readonly<Record<LiveCallSummary["channel"], string>> = {
	call: "Call",
	web_chat: "Web chat",
	sms: "Text",
};

const REQUEST_KIND_WORDS: Readonly<Record<LiveRequestView["kind"], string>> = {
	say: "Line to say",
	wrap_up: "You'll call them back",
	take_over: "You took the chat over",
	hand_back: "You handed the chat back",
};

function requestState(r: LiveRequestView): SafeHtml {
	switch (r.state) {
		case "waiting":
			return pill("Waiting for the next turn", "copper");
		case "said":
			return pill("Done", "mint");
		case "refused":
			return html`${pill("Not said", "danger")} ${LIVE_WORDS[r.reason ?? ""] ?? "The receptionist refused it."}`;
		case "not_reached":
			return pill("The call ended first");
	}
}

const who = (c: LiveCallSummary): SafeHtml =>
	c.contact !== null
		? said(c.contact)
		: c.from !== null
			? html`<span class="mono">${c.from}</span>`
			: html`Unknown`;

function tags(c: LiveCallSummary): SafeHtml {
	return html`${pill(CHANNEL_WORDS[c.channel])}${c.urgent ? html` ${pill("Urgent", "danger")}` : ""}${c.simulated ? html` ${pill("Simulated")}` : ""}${c.taken_over ? html` ${pill("You hold this chat", "copper")}` : ""}`;
}

const refresh = (href: string): SafeHtml =>
	html`<p class="desk-actions"><a class="btn" href="${href}">Refresh</a></p>`;

export function liveListPage(
	rows: readonly LiveCallSummary[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Live now",
		active: "/live",
		fmt,
		body: html`${pagehead({
			title: "Live now",
			lede: "Calls and chats the receptionist is in right now. Open one to read along, send a line for the receptionist to say, say you'll call them back, or take a web chat over.",
		})}
${refresh("/live")}
${block(
	"In progress",
	rows.length === 0
		? emptyState(
				"In progress",
				"Nobody is on a call or chat with the receptionist right now.",
			)
		: html`<ul class="desk-list">${rows.map(
				(c) =>
					html`<li class="desk-card"><p>${tags(c)} <a href="/live/${c.id}"><b>${who(c)}</b></a></p>
<p>${c.intent}</p>
<p class="hint">Started ${fmt.timeInText(c.started_at)} · last words ${fmt.timeInText(c.last_at)}</p></li>`,
			)}</ul>`,
)}`,
	});
}

function transcript(v: LiveCallView, fmt: Formatter): SafeHtml {
	if (v.turns.length === 0)
		return emptyState("Words so far", "Nothing has been said yet.");
	return html`<ol class="desk-list" aria-label="Words so far">${v.turns.map(
		(t) =>
			html`<li class="desk-card"><p class="hint">${t.role === "caller" ? "Caller" : "Receptionist"} · ${fmt.timeInText(t.at)}</p><p>${said(t.text)}</p></li>`,
	)}</ol>`;
}

function actions(v: LiveCallView): SafeHtml {
	if (!v.live)
		return html`<p class="hint" role="status">This ${v.channel === "call" ? "call" : "chat"} has ended. Nothing more can be sent into it.</p>`;
	const button = (action: string, shown: string, cls = "") =>
		html`<form method="post" action="/live/${v.id}/${action}"><button type="submit"${cls === "" ? "" : html` class="${cls}"`}>${shown}</button></form>`;
	const say = v.can.say
		? html`<form class="desk-actions" method="post" action="/live/${v.id}/say"><label class="field"><span>A line for the receptionist to ${v.channel === "call" ? "say" : "write"}</span><input name="text" maxlength="300" required></label><button type="submit" class="btn-primary">Send the line</button></form>
<p class="hint">Text only, at most 300 characters. No prices or figures: send those in a quote. ${v.channel === "call" ? "It is said when the caller next stops talking." : "It is posted at the visitor's next message or within a few seconds."}</p>`
		: "";
	const buttons = [
		v.can.callback ? button("callback", "I'll call them back now") : "",
		v.can.take_over ? button("take-over", "Take the chat over") : "",
		v.can.hand_back ? button("hand-back", "Hand back to the receptionist") : "",
	].filter((b) => b !== "");
	return html`${say}${buttons.length === 0 ? "" : html`<div class="desk-actions">${buttons}</div>`}`;
}

function requests(v: LiveCallView, fmt: Formatter): SafeHtml {
	if (v.requests.length === 0)
		return emptyState("What you sent", "You have not sent anything into it.");
	return html`<ul class="desk-list">${v.requests.map(
		(r) =>
			html`<li class="desk-card"><p><b>${REQUEST_KIND_WORDS[r.kind]}</b>${r.text === null ? "" : html`: ${said(r.text)}`}</p><p class="hint">${fmt.timeInText(r.at)} · ${requestState(r)}</p></li>`,
	)}</ul>`;
}

export function liveCallPage(v: LiveCallView, fmt: Formatter): SafeHtml {
	return page({
		title: "Live now",
		active: "/live",
		fmt,
		detail: true,
		body: html`${pagehead({
			title: html`${CHANNEL_WORDS[v.channel]} with ${who(v)}`,
			tags: tags(v),
			lede: v.live
				? html`Started ${fmt.timeInText(v.started_at)}.`
				: html`Ended ${fmt.timeInText(v.ended_at ?? v.last_at)}. <a href="/calls/${v.id}">Open the call record</a>.`,
		})}
${refresh(`/live/${v.id}`)}
${block(
	"What they seem to want",
	v.intent_lines.length === 0
		? html`<p>Not clear yet.</p>`
		: html`<ul>${v.intent_lines.map((l) => html`<li>${l}</li>`)}</ul>`,
	"Read from what the call has stored, not guessed",
)}
${block("Your word", actions(v))}
${block("What you sent", requests(v, fmt))}
${block("Words so far", transcript(v, fmt), "Card numbers are hidden")}`,
	});
}
