import type { CallView } from "../../services/inspection.js";
import { actorClass, kindClass, roleClass } from "./classes.js";
import {
	block,
	col,
	details,
	emptyState,
	label,
	pill,
	statusPill,
	table,
	text,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";

/** The whole record of a call, for when the note and the words are not enough. */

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
export function notConfirmedHeard(metrics: unknown): boolean {
	return (metrics as { heard?: unknown } | null)?.heard === "unconfirmed";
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

function facts(view: CallView, fmt: Formatter): SafeHtml {
	const { call } = view;
	const disclosure = view.consents.find((c) => c.kind === "ai_disclosure");
	return html`<dl class="facts">
<dt>Direction</dt><dd>${label(call.direction)}</dd>
<dt>To</dt><dd class="mono">${text(call.toE164)}</dd>
<dt>Provider</dt><dd>${label(call.provider)}</dd>
<dt>Started</dt><dd class="when">${fmt.exact(call.startedAt)}</dd>
<dt>Ended</dt><dd class="when">${fmt.exact(call.endedAt)}</dd>
<dt>Length</dt><dd>${duration(call.startedAt, call.endedAt)}</dd>
<dt>End reason</dt><dd>${call.endReason === null ? "-" : statusPill(call.endReason)}</dd>
<dt>AI disclosed at</dt><dd class="when">${fmt.exact(call.aiDisclosedAt)}</dd>
<dt>Disclosure wording</dt><dd class="mono">${disclosure === undefined ? "None recorded" : disclosure.wordingVersion}</dd>
<dt>Recording consent</dt><dd>${statusPill(call.recordingConsent)}${call.recordingEnabled ? " (recording on)" : ""}</dd>
<dt>Summary</dt><dd>${text(call.summary)}</dd>
<dt>Contact id</dt><dd${call.contactId === null ? "" : html` class="mono copy"`}>${call.contactId ?? "None linked to this call"}</dd>
</dl>`;
}

type Turn = CallView["turns"][number];

function recorded(t: Turn): SafeHtml {
	const chips = [
		...(t.sttConfidence === null
			? []
			: [`confidence ${t.sttConfidence.toFixed(2)}`]),
		...metricsList(t.metrics),
	];
	return html`<li class="turn turn-line ${roleClass(t.role)} ${kindClass(t.kind)}">
<div class="turn-head"><b>${label(t.role)}</b><span>#${t.seq}</span><span>${label(t.kind)}</span>${t.wasInterrupted ? statusPill("interrupted") : ""}${notConfirmedHeard(t.metrics) ? pill("Not confirmed heard", "neutral") : ""}</div>
<p>${t.text}</p>
${chips.length === 0 ? "" : html`<ul class="turn-metrics" aria-label="Turn metrics">${chips.map((c) => html`<li class="kv">${c}</li>`)}</ul>`}
</li>`;
}

function changes(view: CallView, fmt: Formatter): SafeHtml {
	if (view.audit_events.length === 0)
		return emptyState("Record of changes", "No change is on record.");
	return html`<div class="panel timeline-panel"><ol class="timeline" aria-label="Record of changes">${view.audit_events.map(
		(a) =>
			html`<li class="tl-item ${actorClass(a.actorType)}"><span class="tl-when">${fmt.exact(a.at)}</span><div class="tl-body"><p class="tl-action">${a.action}</p><p class="tl-meta">${pill(label(a.actorType), "neutral")}${a.entityType === null ? html`<span class="mono">-</span>` : html`<span class="mono">${`${a.entityType} ${a.entityId ?? ""}`}</span>`}</p></div></li>`,
	)}</ol></div>`;
}

export function callDetails(view: CallView, fmt: Formatter): SafeHtml {
	return details(
		"Details",
		html`${block("The call", facts(view, fmt))}
${block(
	"Everything recorded",
	view.turns.length === 0
		? emptyState("Everything recorded", "Nothing was recorded.")
		: html`<div class="panel thread-panel"><ol class="transcript">${view.turns.map(recorded)}</ol></div>`,
)}
${block(
	"Steps",
	table(
		"Steps",
		[
			col("At", "time"),
			col("Tool", "code"),
			col("Status", "status"),
			col("Call id", "code"),
		],
		view.tool_invocations.map((i) => ({
			cells: [
				fmt.exact(i.createdAt),
				html`<b>${i.toolName}</b>`,
				statusPill(i.status),
				i.toolCallId,
			],
		})),
		"No steps.",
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
				fmt.exact(c.createdAt),
				label(c.kind),
				statusPill(c.status),
				c.wordingVersion,
			],
		})),
		"No consent records.",
	),
)}
${block("Record of changes", changes(view, fmt))}`,
	);
}
