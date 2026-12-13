import {
	CHANGE_WORDS,
	EMOJI,
	FORMALITY,
	LENGTHS,
	MIN_OBSERVATIONS,
	type StyleParts,
} from "../../domain/style/index.js";
import type { StyleSeen, StyleTried } from "../../services/style_port.js";
import { block, emptyState, field, note, pagehead } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * Settings > Your writing style (D-155): what was learned from his own messages, what he set, what
 * is used, a way to try it on words, to paste a message to learn from, to switch it, and to forget
 * it all. Shows no message: nothing of one is kept.
 */

export const STYLE_PATH = "/settings/style";

const PARTS: readonly { key: keyof StyleParts; called: string }[] = [
	{ key: "greeting", called: "Greeting" },
	{ key: "sign_off", called: "Sign-off" },
	{ key: "formality", called: "Tone" },
	{ key: "length", called: "Length" },
	{ key: "emoji", called: "Emoji" },
	{ key: "phrases", called: "Phrases you use" },
	{ key: "avoid", called: "Words you avoid" },
];

function shown(value: unknown): string {
	if (value === undefined) return "Not learned yet";
	if (value === null) return "None";
	if (Array.isArray(value))
		return value.length === 0 ? "None" : value.join(", ");
	return String(value);
}

/** What the edit form shows for a part: his own setting, else empty (learned). */
function setting(value: unknown): string {
	if (value === undefined) return "";
	if (value === null) return "none";
	if (Array.isArray(value)) return value.join(", ");
	return String(value);
}

export interface StylePageView {
	readonly seen: StyleSeen | undefined;
	readonly tried?: StyleTried;
	readonly tried_text?: string;
	readonly notice?: {
		readonly words: string;
		readonly tone: "copper" | "neutral";
	};
}

export function stylePage(view: StylePageView, fmt: Formatter): SafeHtml {
	const { seen } = view;
	const head = pagehead({
		title: "Your writing style",
		lede: "Drafts Gandalf writes to customers can sound like you. It learns from messages you approve as you wrote them, from your changes to its drafts, and from messages you paste here. It keeps no message and no customer's name, number or address: only the shapes below. Every draft still waits for your yes to its exact words.",
	});
	if (seen === undefined)
		return page({
			title: "Your writing style",
			active: STYLE_PATH,
			fmt,
			body: html`${head}${emptyState("Not here", "Your writing style cannot be reached from these pages right now.")}`,
		});
	const evidence = seen.evidence;
	const count = evidence.approved + evidence.edited + evidence.samples;
	const status = html`<p><b>${seen.enabled ? "On" : "Off"}</b>: ${
		seen.enabled
			? "your style is learned from your messages and put on new drafts."
			: "nothing is learned from your messages and no draft is changed."
	}</p>
<p class="hint">Learned from ${count} ${count === 1 ? "message" : "messages"}: ${evidence.approved} approved as written, ${evidence.edited} you changed, ${evidence.samples} pasted.${
		seen.ready
			? ""
			: ` It needs ${MIN_OBSERVATIONS - count} more before it says anything.`
	}${seen.updated_at === null ? "" : ` Settings last changed ${fmt.timeInText(seen.updated_at)}.`}</p>
<form class="desk-actions" method="post" action="${STYLE_PATH}/switch"><input type="hidden" name="on" value="${seen.enabled ? "0" : "1"}"><button type="submit" class="btn-primary">${seen.enabled ? "Turn off" : "Turn on"}</button></form>`;
	const table = html`<table class="table"><thead><tr><th scope="col">Part</th><th scope="col">Learned</th><th scope="col">Set by you</th><th scope="col">Used</th></tr></thead><tbody>${PARTS.map(
		(p) =>
			html`<tr><th scope="row">${p.called}</th><td>${shown(seen.learned[p.key])}</td><td>${
				seen.overrides[p.key] === undefined ? "-" : shown(seen.overrides[p.key])
			}</td><td>${shown(seen.effective[p.key])}</td></tr>`,
	)}</tbody></table>`;
	const o = seen.overrides;
	const choice = (values: readonly string[]) =>
		[["", "Learned"] as const, ...values.map((v) => [v, v] as const)] as const;
	const edit = html`<form class="desk-card desk-form" method="post" action="${STYLE_PATH}/save">
${field(["greeting", "Greeting ({name} is the customer's first name; none for no greeting)", setting(o.greeting), undefined, "Hi {name},"])}
${field(["sign_off", "Sign-off (none for no sign-off)", setting(o.sign_off), undefined, "Thanks, Bobby"])}
${field(["formality", "Tone", o.formality ?? "", choice(FORMALITY)])}
${field(["length", "Length", o.length ?? "", choice(LENGTHS)])}
${field(["emoji", "Emoji", o.emoji ?? "", choice(EMOJI)])}
${field(["phrases", "Phrases you use, with commas between", setting(o.phrases), undefined, "no worries, sounds good"])}
${field(["avoid", "Words you avoid, with commas between", setting(o.avoid), undefined, "kindly, regarding"])}
<p class="hint">Leave a box empty to use what was learned. No numbers, prices, addresses or links: a style is never where a fact comes from.</p>
<button type="submit" class="btn-primary">Keep these settings</button></form>`;
	const tried =
		view.tried === undefined
			? ""
			: html`<div class="desk-card"><p class="hint">Before</p><pre class="words">${view.tried.before}</pre><p class="hint">After</p><pre class="words">${view.tried.after}</pre>
<p class="hint">${
					view.tried.changes.length === 0
						? "No change."
						: view.tried.changes.map((c) => CHANGE_WORDS[c]).join("; ")
				}${view.tried.avoided.length === 0 ? "" : `. Words you avoid in it: ${view.tried.avoided.join(", ")} (code never changes them).`}${
					view.tried.enabled
						? ""
						: " Your style is off: drafts are not changed until you turn it on."
				}</p></div>`;
	const tryIt = html`<form class="desk-card desk-form" method="post" action="${STYLE_PATH}/preview">
<label class="field"><span>Words to try it on</span><textarea name="text" rows="4" cols="60" maxlength="2000" required>${view.tried_text ?? "Your visit is on Tuesday at 9. Reply STOP to opt out."}</textarea></label>
${field([
	"channel",
	"As",
	"sms",
	[
		["sms", "a text"],
		["email", "an email"],
	],
])}
<button type="submit">Try it</button></form>${tried}`;
	const sample = html`<form class="desk-card desk-form" method="post" action="${STYLE_PATH}/sample">
<label class="field"><span>A message you wrote to a customer</span><textarea name="text" rows="5" cols="60" maxlength="2000" required></textarea></label>
<p class="hint">Only what code reads from it is kept (greeting, sign-off, tone, length, common phrases). Names, numbers, addresses, links and card numbers are taken out first.</p>
<button type="submit">Learn from this</button></form>`;
	const reset = html`<form class="desk-card desk-form" method="post" action="${STYLE_PATH}/reset">
<label class="field"><input type="checkbox" name="confirm" value="yes" required><span>Forget everything learned and everything I set</span></label>
<button type="submit">Start over</button></form>`;
	return page({
		title: "Your writing style",
		active: STYLE_PATH,
		fmt,
		body: html`${head}
${view.notice === undefined ? "" : note(view.notice.words, view.notice.tone)}
${block("Now", status)}
${block("Your style", table, "Set by you wins over learned")}
${block("Change it", edit)}
${block("Try it", tryIt, "Changes nothing")}
${block("Teach it", sample)}
${block("Start over", reset)}`,
	});
}
