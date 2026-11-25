import { COMPUTER_ACTIONS } from "../../domain/computer_use/policy.js";
import { sentenceCase } from "../../domain/design/owner_words.js";
import type { DeskSessionView } from "../../services/computer_use/desk.js";
import { label, pagehead, words } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

export interface DeskView {
	readonly killed: boolean;
	readonly sessions: readonly DeskSessionView[];
}

/**
 * What waits for a yes, exactly as stored: it holds an app or a key the agent chose. Only a text
 * that is wholly one of our own actions is put in words.
 */
const asked = (stored: string): string =>
	(COMPUTER_ACTIONS as readonly string[]).includes(stored)
		? label(stored)
		: stored;

/**
 * Approvals and live computer-use sessions. Approve and deny are the only
 * writes. Screen text is not shown: it is untrusted data and stays on the
 * companion side.
 */
export function deskPage(view: DeskView, fmt: Formatter): SafeHtml {
	const pending = view.sessions.flatMap((session) =>
		session.pending.map((item) => ({ ...item, label: session.label })),
	);
	return page({
		title: "Computer",
		active: "/desk",
		fmt,
		body: html`${pagehead({
			title: "Computer",
			lede: "What the assistant asks to do on this computer, and what is in use now.",
		})}${view.killed ? html`<p class="note note-danger">Computer control is stopped. Nothing can run.</p>` : ""}
<section class="block"><div class="block-head"><h2>Waiting for your yes</h2><p class="hint">One action at a time</p></div>
${
	pending.length === 0
		? html`<p class="hint">Nothing is waiting.</p>`
		: html`<ul class="desk-list">${pending.map(
				(item) =>
					html`<li class="desk-card"><p><b>${asked(item.summary)}</b></p><p class="hint">${item.label}</p>
<form class="desk-actions" method="post" action="/desk/approvals/${item.id}">
<button type="submit" name="decision" value="approve" class="btn-primary">Approve</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form></li>`,
			)}</ul>`
}
</section>
<section class="block"><div class="block-head"><h2>In use now</h2></div>
${
	view.sessions.length === 0
		? html`<p class="hint">Nothing is in use.</p>`
		: html`<ul class="desk-list">${view.sessions.map(
				(session) =>
					html`<li class="desk-card"><p><b>${session.label}</b></p><p class="hint">${session.actions} ${session.actions === 1 ? "action" : "actions"} · until ${fmt.timeInText(new Date(session.expires_at_ms))}</p><p class="hint">${sentenceCase(session.allow.map(words).join(", "))}</p></li>`,
			)}</ul>`
}
</section>
<form class="desk-stop" method="post" action="/desk/kill"><button type="submit" class="btn-danger">Stop all computer control</button></form>`,
	});
}
