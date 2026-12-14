import type { SetupStep, SetupView } from "../../domain/onboarding/setup.js";
import type {
	FactForReview,
	ImportSummary,
} from "../../services/onboarding/website_import.js";
import {
	block,
	details,
	emptyState,
	note,
	pagehead,
	said,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/*
 * Home > Setup (D-164): the checklist, reading the owner's website into facts he accepts or rejects
 * one by one, each beside the page and the words it came from. A fact is written to the business
 * file only by his Accept of the exact value shown; what the website does not say stays unknown.
 */

export const SETUP_PATH = "/setup";

export interface SetupPageView {
	readonly here: boolean;
	readonly reads_websites: boolean;
	readonly setup?: SetupView | undefined;
	readonly latest?:
		| { summary: ImportSummary; facts: readonly FactForReview[] }
		| null
		| undefined;
	readonly notice?:
		| { readonly words: string; readonly tone: "copper" | "neutral" }
		| undefined;
}

const STATE_WORDS: Readonly<Record<SetupStep["state"], string>> = {
	done: "Done",
	todo: "To do",
	unknown: "Not known",
};

const WHERE: Readonly<Record<SetupStep["action"], string>> = {
	import: "Read your website below",
	practice: "Try a practice call on the phone",
	connections: "Settings, Connections",
	pairing: "On this computer",
	alerts: "On the phone, Settings",
	none: "",
};

function checklist(view: SetupView): SafeHtml {
	return html`<p><b>${view.done} of ${view.total}</b> done${view.complete ? ": setup is complete." : "."}</p>
<table class="table"><thead><tr><th scope="col">Step</th><th scope="col">State</th><th scope="col">What is there</th><th scope="col">Where</th></tr></thead><tbody>${view.steps.map(
		(s) =>
			html`<tr><th scope="row">${s.title}${s.optional ? " (optional)" : ""}</th><td>${STATE_WORDS[s.state]}</td><td>${s.detail}</td><td>${s.state === "done" ? "" : WHERE[s.action]}</td></tr>`,
	)}</tbody></table>`;
}

/** The Home page's line while setup is not complete. */
export function setupBanner(view: SetupView | undefined): SafeHtml | string {
	if (view === undefined || view.complete) return "";
	return html`<p class="note note-neutral"><span>Setup: ${view.done} of ${view.total} steps done. <a href="${SETUP_PATH}">Finish setup</a></span></p>`;
}

function factRow(f: FactForReview, fmt: Formatter): SafeHtml {
	const { now } = f;
	const decided =
		f.state === "proposed"
			? html`<form class="desk-actions" method="post" action="${SETUP_PATH}/facts/${f.proposal_id}/accept"><input type="hidden" name="path" value="${f.path}"><input type="hidden" name="value_json" value="${f.value_json}"><button type="submit" class="btn-primary">Accept</button></form>
<form class="desk-actions" method="post" action="${SETUP_PATH}/facts/${f.proposal_id}/reject"><button type="submit">Reject</button></form>`
			: html`<p><b>${f.state === "confirmed" ? "Accepted" : f.state === "declined" ? "Rejected" : "Replaced by a newer one"}</b></p>`;
	return html`<div class="desk-card"><h3>${f.title}</h3>
<p class="hint">The website says</p><p>${said(f.quote)}</p>
<p class="hint">On the page</p><p>${said(f.source_url)}</p>
<p class="hint">Would be saved as</p><p>${said(f.shown)}</p>
<p class="hint">Now</p><p>${said(now)}</p>
${details("The exact value", html`<pre class="words">${f.path}: ${f.value_json}</pre><p class="hint">Proposed ${fmt.timeInText(f.created_at)}.</p>`)}
${decided}</div>`;
}

export function setupPage(view: SetupPageView, fmt: Formatter): SafeHtml {
	const head = pagehead({
		title: "Setup",
		lede: 'What Gandalf needs before it answers your calls. Facts come only from what you accept; anything not set up is said to callers as "someone will follow up".',
	});
	if (!view.here || view.setup === undefined)
		return page({
			title: "Setup",
			active: SETUP_PATH,
			fmt,
			body: html`${head}${emptyState("Not here", "Setup cannot be reached from these pages right now.")}`,
		});
	const latest = view.latest ?? null;
	const form = view.reads_websites
		? html`<form class="desk-card desk-form" method="post" action="${SETUP_PATH}/import">
<label class="field"><span>Your website's address</span><input type="text" name="address" placeholder="https://www.example.com" autocomplete="off" maxlength="300" required></label>
<p class="hint">A few pages of your own site are read, as its robots.txt allows. Nothing is saved until you accept it, fact by fact.</p>
<button type="submit" class="btn-primary">Read my website</button></form>`
		: emptyState(
				"Not set up",
				"Reading a website is off on this computer. Bobby turns it on.",
			);
	const summary =
		latest === null
			? ""
			: html`<p>${latest.summary.state === "failed" ? (latest.summary.failure_words ?? "Nothing was read.") : `Read ${latest.summary.pages.filter((p) => p.result.startsWith("read")).length} pages; ${latest.summary.facts} facts found.`}${latest.summary.used_model ? " A model also pointed at words; each was checked against the page." : ""}</p>
${details("Pages", html`<ul>${latest.summary.pages.map((p) => html`<li>${said(p.url)}: ${p.result.replaceAll("_", " ")}</li>`)}</ul>`)}`;
	const facts =
		latest === null || latest.facts.length === 0
			? latest === null
				? ""
				: emptyState(
						"No facts",
						"The website did not state anything Gandalf can use. What it does not say stays unknown.",
					)
			: html`${latest.facts.map((f) => factRow(f, fmt))}`;
	return page({
		title: "Setup",
		active: SETUP_PATH,
		fmt,
		body: html`${head}
${view.notice === undefined ? "" : note(view.notice.words, view.notice.tone)}
${block("Checklist", checklist(view.setup))}
${block("Read your website", html`${form}${summary}`, "Changes nothing until you accept")}
${block("What it found", html`${facts}`, "Accept or reject each one")}
${block("Hear it", html`<p>To hear how the receptionist answers with these facts, start a practice call on the phone: More, Setup, Practice call. It is a simulation; no call is made.</p>`)}`,
	});
}
