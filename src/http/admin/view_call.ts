import type { CallView } from "../../services/inspection.js";
import type { LeadPhoto } from "../../services/website/photos.js";
import { actorClass, kindClass, roleClass } from "./classes.js";
import {
	block,
	col,
	emptyState,
	flags,
	pagehead,
	pill,
	statusPill,
	table,
	text,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { icon } from "./icons.js";
import { page } from "./layout.js";

/**
 * How a stored metric reads (UR-4 as re-ruled): a whole number as stored; any other
 * finite number rounded to at most two decimals, trailing zeros trimmed; a value the
 * rounding cannot represent sensibly (non-finite, or |v| >= 1e15) as `String(value)`.
 * Display only: the stored value is unchanged.
 */
export function metricValue(value: number): string {
	if (
		Number.isInteger(value) ||
		!Number.isFinite(value) ||
		Math.abs(value) >= 1e15
	)
		return String(value);
	const rounded = Math.round(value * 100) / 100;
	return String(rounded === 0 ? 0 : rounded);
}

/** Each numeric metric as "key value", in stored order. */
function metricsList(metrics: unknown): string[] {
	if (typeof metrics !== "object" || metrics === null) return [];
	return Object.entries(metrics)
		.filter(([, value]) => typeof value === "number")
		.map(([key, value]) => `${key} ${metricValue(value as number)}`);
}

/** BR-5: the transport never reported what the caller heard of this turn. */
function notConfirmedHeard(metrics: unknown): boolean {
	return (metrics as { heard?: unknown } | null)?.heard === "unconfirmed";
}

type Turn = CallView["turns"][number];

/** Speech is a bubble (caller on steel, assistant on mint-rimmed glass); everything else is a slim system line. */
function turnItem(t: Turn): SafeHtml {
	const chips = [
		...(t.sttConfidence === null
			? []
			: [`confidence ${t.sttConfidence.toFixed(2)}`]),
		...metricsList(t.metrics),
	];
	const line = t.role === "system" || t.kind !== "speech";
	return html`<li class="turn ${roleClass(t.role)} ${kindClass(t.kind)}${line ? " turn-line" : ""}">
<div class="turn-head"><b>${t.role}</b><span>#${t.seq}</span><span>${t.kind}</span>${t.wasInterrupted ? pill("interrupted", "neutral") : ""}${notConfirmedHeard(t.metrics) ? pill("not confirmed heard", "neutral") : ""}</div>
<p>${t.text}</p>
${chips.length === 0 ? "" : html`<ul class="turn-metrics" aria-label="Turn metrics">${chips.map((c) => html`<li class="kv">${c}</li>`)}</ul>`}
</li>`;
}

function facts(view: CallView, fmt: Formatter): SafeHtml {
	const { call } = view;
	const disclosure = view.consents.find((c) => c.kind === "ai_disclosure");
	return html`<dl class="facts">
<dt>Direction</dt><dd>${call.direction}</dd>
<dt>From</dt><dd class="mono">${text(call.fromE164)}</dd>
<dt>To</dt><dd class="mono">${text(call.toE164)}</dd>
<dt>Provider</dt><dd>${call.provider}</dd>
<dt>Started</dt><dd class="when">${fmt.time(call.startedAt)}</dd>
<dt>Ended</dt><dd class="when">${fmt.time(call.endedAt)}</dd>
<dt>End reason</dt><dd>${call.endReason === null ? "-" : statusPill(call.endReason)}</dd>
<dt>AI disclosed at</dt><dd class="when">${fmt.time(call.aiDisclosedAt)}</dd>
<dt>Disclosure wording</dt><dd>${disclosure === undefined ? "none recorded" : disclosure.wordingVersion}</dd>
<dt>Recording consent</dt><dd>${statusPill(call.recordingConsent)}${call.recordingEnabled ? " (recording on)" : ""}</dd>
<dt>Summary</dt><dd>${text(call.summary)}</dd>
</dl>`;
}

function contactCard(view: CallView): SafeHtml {
	const { call } = view;
	if (call.contactId === null) {
		return html`<section class="panel side-card contact-card is-empty" aria-label="Linked contact">
<p class="eyebrow">Linked contact</p>
<dl class="facts">
<dt>Contact</dt><dd>${text(view.contact_name)}</dd>
<dt>Contact id</dt><dd>none linked to this call</dd>
</dl>
</section>`;
	}
	return html`<section class="panel side-card contact-card" aria-label="Linked contact">
<p class="eyebrow">Linked contact</p>
<dl class="facts">
<dt>Contact</dt><dd><a href="/contacts/${call.contactId}">${text(view.contact_name)}</a></dd>
<dt>Contact id</dt><dd class="mono copy">${call.contactId}</dd>
</dl>
</section>`;
}

function timeline(view: CallView, fmt: Formatter): SafeHtml {
	if (view.audit_events.length === 0)
		return emptyState("Audit events", "No audit events.");
	return html`<div class="panel timeline-panel"><ol class="timeline" aria-label="Audit events">${view.audit_events.map(
		(a) =>
			html`<li class="tl-item ${actorClass(a.actorType)}"><time datetime="${a.at.toISOString()}">${fmt.time(a.at)}</time><div class="tl-body"><p class="tl-action">${a.action}</p><p class="tl-meta">${pill(a.actorType, "neutral")}${a.entityType === null ? html`<span class="mono">-</span>` : html`<span class="mono">${`${a.entityType} ${a.entityId ?? ""}`}</span>`}</p></div></li>`,
	)}</ol></div>`;
}

/** "42 s" or "3 min 02 s" from the stored start and end; "-" while a call has no end. */
function duration(start: Date, end: Date | null): string {
	if (end === null) return "-";
	const seconds = Math.max(
		0,
		Math.round((end.getTime() - start.getTime()) / 1000),
	);
	if (seconds < 60) return `${seconds} s`;
	return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

/** Counts derived from the record itself: nothing here is new data. */
function strip(view: CallView): SafeHtml {
	const item = (value: string | number, label: string) =>
		html`<li><b>${value}</b><span>${label}</span></li>`;
	return html`<ul class="metric-strip" aria-label="Call in numbers">
${item(duration(view.call.startedAt, view.call.endedAt), "duration")}
${item(view.turns.length, view.turns.length === 1 ? "turn" : "turns")}
${item(view.tool_invocations.length, view.tool_invocations.length === 1 ? "tool call" : "tool calls")}
${item(view.audit_events.length, view.audit_events.length === 1 ? "audit event" : "audit events")}
</ul>`;
}

/** Photos sent with the request, each a link: a photo opens on its own, never inside a page. */
function photosBlock(photos: readonly LeadPhoto[]): SafeHtml {
	if (photos.length === 0) return html``;
	return block(
		"Photos",
		html`<ul class="panel">${photos.map(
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
	const tags = html`${flags({ is_seeded: call.isSeeded, is_simulated: call.isSimulated })}${call.urgent ? pill("urgent", "danger") : ""}`;
	const turns = view.turns.map(turnItem);
	return page({
		title: "Call",
		active: "/calls",
		detail: true,
		fmt,
		body: html`${pagehead({
			eyebrow: `Call · ${call.direction}`,
			title: html`Call <span class="h1-meta">${fmt.time(call.startedAt)}</span>`,
			tags,
		})}
${strip(view)}
<div class="call-grid">
<aside class="call-side" aria-label="Call facts">
<section class="panel side-card hud"><p class="eyebrow">Call facts</p>
${facts(view, fmt)}
</section>
${contactCard(view)}
</aside>
<section class="call-thread" aria-label="Transcript">
<div class="block-head"><h2>Transcript</h2><p class="hint">${`${view.turns.length} ${view.turns.length === 1 ? "turn" : "turns"}`}</p></div>
${turns.length === 0 ? emptyState("Transcript", "No turns recorded.", "calls") : html`<div class="panel thread-panel"><ol class="transcript">${turns}</ol></div>`}
</section>
</div>
${photosBlock(photos)}
${block(
	"Tool invocations",
	table(
		"Tool invocations",
		[
			col("At", "time"),
			col("Tool", "code"),
			col("Status", "status"),
			col("Call id", "code"),
		],
		view.tool_invocations.map((i) => ({
			cells: [
				fmt.time(i.createdAt),
				html`<b>${i.toolName}</b>`,
				statusPill(i.status),
				i.toolCallId,
			],
		})),
		"No tool invocations.",
	),
)}
${block(
	"Consent records",
	table(
		"Consent records",
		[
			col("At", "time"),
			col("Kind", "label"),
			col("Status", "status"),
			col("Wording version", "code"),
		],
		view.consents.map((c) => ({
			cells: [
				fmt.time(c.createdAt),
				words(c.kind),
				statusPill(c.status),
				c.wordingVersion,
			],
		})),
		"No consent records.",
	),
)}
${block("Audit events", timeline(view, fmt))}`,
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
<p class="eyebrow">Inspection</p>
<h1>${title}</h1>
<p class="lede">${message}</p>
<p class="message-actions"><a href="/" class="btn">Back to the overview</a><a href="/calls" class="btn btn-ghost">Calls</a></p>
</div>`,
	});
}
