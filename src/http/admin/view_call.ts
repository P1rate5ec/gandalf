import type { CallView } from "../../services/inspection.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { badge, flags, page, statusBadge, table } from "./layout.js";

const text = (value: string | null | undefined): string => value ?? "-";

function metricsText(metrics: unknown): string {
	if (typeof metrics !== "object" || metrics === null) return "";
	return Object.entries(metrics)
		.filter(([, value]) => typeof value === "number")
		.map(([key, value]) => `${key} ${String(value)}`)
		.join(", ");
}

export function callPage(view: CallView, fmt: Formatter): SafeHtml {
	const { call } = view;
	const disclosure = view.consents.find((c) => c.kind === "ai_disclosure");
	const turns = view.turns.map((t) => {
		const metrics = metricsText(t.metrics);
		return html`<li class="turn turn-${t.role}">
<div class="turn-head"><b>${t.role}</b><span>#${t.seq}</span><span>${t.kind}</span>${t.wasInterrupted ? badge("interrupted", "open") : ""}${t.sttConfidence === null ? "" : html`<span>confidence ${t.sttConfidence.toFixed(2)}</span>`}${metrics ? html`<span class="mono">${metrics}</span>` : ""}</div>
<p>${t.text}</p>
</li>`;
	});
	return page({
		title: "Call",
		active: "/calls",
		fmt,
		body: html`<h1>Call ${flags({ is_seeded: call.isSeeded, is_simulated: call.isSimulated })}${call.urgent ? badge("urgent", "urgent") : ""}</h1>
<dl class="facts">
<dt>Direction</dt><dd>${call.direction}</dd>
<dt>From</dt><dd class="mono">${text(call.fromE164)}</dd>
<dt>To</dt><dd class="mono">${text(call.toE164)}</dd>
<dt>Contact</dt><dd>${call.contactId === null ? text(view.contact_name) : html`<a href="/contacts/${call.contactId}">${text(view.contact_name)}</a>`}</dd>
<dt>Contact id</dt><dd class="mono copy">${text(call.contactId)}</dd>
<dt>Provider</dt><dd>${call.provider}</dd>
<dt>Started</dt><dd>${fmt.time(call.startedAt)}</dd>
<dt>Ended</dt><dd>${fmt.time(call.endedAt)}</dd>
<dt>End reason</dt><dd>${text(call.endReason)}</dd>
<dt>AI disclosed at</dt><dd>${fmt.time(call.aiDisclosedAt)}</dd>
<dt>Disclosure wording</dt><dd>${disclosure === undefined ? "none recorded" : disclosure.wordingVersion}</dd>
<dt>Recording consent</dt><dd>${call.recordingConsent}${call.recordingEnabled ? " (recording on)" : ""}</dd>
<dt>Summary</dt><dd>${text(call.summary)}</dd>
</dl>
<h2>Transcript</h2>
${turns.length === 0 ? html`<p class="lede">No turns recorded.</p>` : html`<ol class="transcript">${turns}</ol>`}
<h2>Consent records</h2>
${table(
	"Consent records",
	["At", "Kind", "Status", "Wording version"],
	view.consents.map(
		(c) =>
			html`<tr><td>${fmt.time(c.createdAt)}</td><td>${c.kind}</td><td>${c.status}</td><td>${c.wordingVersion}</td></tr>`,
	),
	"No consent records.",
)}
<h2>Tool invocations</h2>
${table(
	"Tool invocations",
	["At", "Tool", "Status", "Call id"],
	view.tool_invocations.map(
		(i) =>
			html`<tr><td>${fmt.time(i.createdAt)}</td><td>${i.toolName}</td><td>${statusBadge(i.status)}</td><td class="mono">${i.toolCallId}</td></tr>`,
	),
	"No tool invocations.",
)}
<h2>Audit events</h2>
${table(
	"Audit events",
	["At", "Actor", "Action", "Entity"],
	view.audit_events.map(
		(a) =>
			html`<tr><td>${fmt.time(a.at)}</td><td>${a.actorType}</td><td>${a.action}</td><td>${a.entityType === null ? "-" : `${a.entityType} ${a.entityId ?? ""}`}</td></tr>`,
	),
	"No audit events.",
)}`,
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
		body: html`<h1>${title}</h1><p class="lede">${message}</p>`,
	});
}
