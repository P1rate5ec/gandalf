import type { DeskSessionView } from "../../services/computer_use/desk.js";
import { pagehead } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

export interface DeskView {
	readonly killed: boolean;
	readonly sessions: readonly DeskSessionView[];
}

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
		title: "Desk",
		active: "/desk",
		fmt,
		body: html`${pagehead({
			eyebrow: "Desk",
			title: "Owner assistant",
			lede: "Approve a computer-use action, or stop every session.",
		})}${view.killed ? html`<p class="note note-danger">The kill switch is on. No computer-use action can run.</p>` : ""}
<section class="block"><div class="block-head"><h2>Pending approvals</h2><p class="hint">tier 2 and above, one action at a time</p></div>
${
	pending.length === 0
		? html`<p class="hint">Nothing is waiting.</p>`
		: html`<ul class="desk-list">${pending.map(
				(item) =>
					html`<li class="desk-card"><p><b>${item.summary}</b></p><p class="hint">${item.label}</p>
<form class="desk-actions" method="post" action="/desk/approvals/${item.id}">
<button type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form></li>`,
			)}</ul>`
}
</section>
<section class="block"><div class="block-head"><h2>Live sessions</h2><p class="hint">short-lived, allow-listed</p></div>
${
	view.sessions.length === 0
		? html`<p class="hint">No live session.</p>`
		: html`<ul class="desk-list">${view.sessions.map(
				(session) =>
					html`<li class="desk-card"><p><b>${session.label}</b></p><p class="hint">${session.actions} actions · until ${fmt.time(new Date(session.expires_at_ms))}</p><p class="hint">${session.allow.join(", ")}</p></li>`,
			)}</ul>`
}
</section>
<form method="post" action="/desk/kill"><button type="submit">Kill switch</button></form>`,
	});
}
