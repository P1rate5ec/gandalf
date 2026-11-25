import type { Running, Sending } from "../../domain/heartbeat/words.js";
import type {
	FollowUpsView,
	getOutboxMessage,
} from "../../services/follow_ups/console.js";
import {
	block,
	col,
	note,
	pagehead,
	stack,
	statusPill,
	table,
	text,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { clockStrip } from "./view_clock.js";
import {
	buttonForm,
	outboxLabel,
	outboxNote,
	SIMULATED_LABEL,
	simulatedPill,
} from "./view_functions.js";

const act = (
	name: string,
	label: string,
	fields: Readonly<Record<string, string>> = {},
) => buttonForm(`/follow-ups/${name}`, label, fields);

/** A form the owner types into. Every field is plain text; the server checks each one. */
function typed(
	name: string,
	label: string,
	fields: readonly (readonly [name: string, hint: string, value?: string])[],
): SafeHtml {
	return html`<form class="desk-card desk-actions" method="post" action="/follow-ups/${name}">${fields.map(
		([field, hint, value]) =>
			html`<input type="text" name="${field}" placeholder="${hint}" aria-label="${hint}" autocomplete="off" value="${value ?? ""}">`,
	)}<button type="submit">${label}</button></form>`;
}

const CAMPAIGNS = [
	"pre_season",
	"past_customer_inactive",
	"cold_lead_30_60_90",
	"lapsed_buyer",
	"job_anniversary",
];

function approvals(view: FollowUpsView): SafeHtml {
	return block(
		"Waiting for your answer",
		table(
			"Messages that wait",
			[
				col("Trigger", "label"),
				col("To", "contact"),
				col("Message", "wide"),
				col("Answer", "status"),
			],
			view.waiting.map((row) => ({
				cells: [
					words(row.trigger_id),
					row.to,
					row.body ?? "The message cannot be built now.",
					html`${
						row.payload_sha256 === null || row.body === null
							? ""
							: act("send-approve", "Approve", {
									queue_id: row.id,
									payload_sha256: row.payload_sha256,
								})
					}${act("send-decline", "Decline", { queue_id: row.id })}`,
				],
			})),
			"Nothing is waiting.",
		),
		"one message at a time, for 24 hours",
	);
}

function dryRun(view: FollowUpsView): SafeHtml {
	const blocked = view.preview.blocked.map((b) => ({
		cells: [
			words(b.trigger_id),
			"-",
			"cannot run",
			`not set: ${b.facts.join(", ")}`,
		],
	}));
	const entries = view.preview.entries.map((e) => ({
		cells: [
			words(e.trigger_id),
			e.recipient ?? "-",
			e.outcome === "send" ? "would be simulated" : words(e.outcome),
			e.reason === null
				? "-"
				: words(e.detail === null ? e.reason : `${e.reason}: ${e.detail}`),
		],
	}));
	return block(
		"What would go out now, and why not",
		table(
			"Dry run",
			[
				col("Trigger", "label"),
				col("To", "contact"),
				col("Outcome", "label"),
				col("Reason", "wide"),
			],
			[...entries, ...blocked],
			"No candidate.",
		),
		view.preview.more ? "the first ones only" : "reads only",
	);
}

function queueAndOutbox(
	view: FollowUpsView,
	fmt: Formatter,
	sending: Sending,
): SafeHtml {
	const label = outboxLabel(sending);
	return html`${block(
		html`Outbox ${simulatedPill(label)}`,
		table(
			"Simulated messages",
			[
				col("When", "time"),
				col("Function", "num"),
				col("Trigger", "label"),
				col("To", "contact"),
				col("Delivery", "wide"),
				col("Message", "label"),
			],
			view.outbox.map((row) => ({
				cells: [
					fmt.time(row.at),
					row.function_number ?? "-",
					words(row.trigger_id),
					row.to,
					label,
					html`<a href="/follow-ups/outbox/${row.id}">open</a>`,
				],
			})),
			"Nothing has been simulated yet.",
		),
	)}${block(
		"Queue",
		table(
			"Queue",
			[
				col("Due", "time"),
				col("Function", "num"),
				col("Trigger", "label"),
				col("To", "contact"),
				col("State", "label"),
				col("Reason", "wide"),
			],
			view.queue.map((row) => ({
				cells: [
					fmt.time(row.due_at),
					row.function_number ?? "-",
					words(row.trigger_id),
					row.to,
					row.state === "sent" ? label : words(row.state),
					row.reason === null ? "-" : words(row.reason),
				],
			})),
			"The queue is empty.",
		),
	)}`;
}

function records(view: FollowUpsView, fmt: Formatter): SafeHtml {
	return html`${block(
		"Jobs that are open",
		html`${table(
			"Open jobs",
			[col("Customer", "name"), col("Service", "label"), col("Record", "wide")],
			view.jobs.map((job) => ({
				cells: [
					stack(text(job.contact), words(job.status)),
					job.service ?? "-",
					html`${act("job-complete", "Complete", { job_id: job.id })}${act("job-event", "On the way", { job_id: job.id, kind: "arrival" })}${act("job-event", "Stage done", { job_id: job.id, kind: "milestone" })}${act("job-event", "Delay", { job_id: job.id, kind: "delay" })}${act("job-cancel", "Cancel", { job_id: job.id })}`,
				],
			})),
			"No open job.",
		)}${typed("job-create", "Create a job", [
			["contact_id", "Contact id"],
			["service_id", "Service key (optional)"],
		])}${typed("job-next-phase", "Set a follow-up date", [
			["job_id", "Job id"],
			["at", "2030-01-31T15:00:00Z"],
		])}`,
	)}${block(
		"Estimates and quotes sent",
		html`${table(
			"Leads that could have an estimate",
			[col("Customer", "name"), col("Status", "label"), col("Record", "wide")],
			view.leads.map((lead) => ({
				cells: [
					text(lead.contact),
					words(lead.status),
					act("estimate-sent", "Estimate sent today", {
						lead_id: lead.id,
						channel: "email",
					}),
				],
			})),
			"No such lead.",
		)}${table(
			"Approved holds and quotes",
			[col("Product", "name"), col("Kind", "label"), col("Record", "wide")],
			view.quotes.map((row) => ({
				cells: [
					row.product,
					row.kind,
					row.kind === "quote"
						? act("quote-sent", "Quote sent today", {
								product_request_id: row.id,
								channel: "email",
							})
						: html`<span class="mono">${row.id}</span>`,
				],
			})),
			"None approved.",
		)}${typed("hold-end", "Set the end of a hold", [
			["product_request_id", "Hold id"],
			["expires_at", "2030-01-31T15:00:00Z"],
		])}`,
	)}${block(
		"Visits, emergencies, complaints",
		html`${table(
			"Visits that have begun",
			[col("When", "time"), col("Customer", "name"), col("Record", "wide")],
			view.visits.map((visit) => ({
				cells: [
					fmt.time(visit.starts_at),
					text(visit.contact),
					act("no-show", "Missed", { appointment_id: visit.id }),
				],
			})),
			"No booked visit has begun.",
		)}${table(
			"Urgent calls",
			[col("When", "time"), col("Record", "wide")],
			view.urgent.map((call) => ({
				cells: [
					html`<a href="/calls/${call.id}">${fmt.time(call.at)}</a>`,
					act("acknowledge", "I have seen it", { call_id: call.id }),
				],
			})),
			"No urgent call.",
		)}${table(
			"Open complaints",
			[col("Customer", "name"), col("Record", "wide")],
			view.complaints.map((row) => ({
				cells: [
					text(row.contact),
					act("complaint-close", "Close", { complaint_id: row.id }),
				],
			})),
			"No open complaint.",
		)}${typed("visit-type", "Set the kind of a visit", [
			["appointment_id", "Visit id"],
			["type", "estimate_visit, pickup, delivery or owner_call"],
		])}`,
	)}${block(
		"A person",
		html`${typed("consent", "Record consent", [
			["contact_id", "Contact id"],
			["channel", "sms or email", "sms"],
			["purpose", "transactional, service or marketing"],
			["status", "given or declined", "given"],
			["source", "call, web_form, paper, in_person or message"],
			["wording_version", "Version of the wording"],
		])}${typed("timezone", "Set their time zone", [
			["contact_id", "Contact id"],
			["timezone", "America/Toronto"],
		])}${typed("opt-out", "Opt them out", [
			["contact_id", "Contact id"],
			["channel", "sms or email", "sms"],
		])}${typed("opt-in", "Opt them in again", [
			["contact_id", "Contact id"],
			["channel", "sms or email", "sms"],
		])}${typed("complaint-open", "Open a complaint", [["contact_id", "Contact id"]])}${typed(
			"contact-event",
			"Record an answer",
			[
				["contact_id", "Contact id"],
				["kind", "declined or invalid_number_or_bounce"],
			],
		)}`,
	)}`;
}

function wording(view: FollowUpsView, fmt: Formatter): SafeHtml {
	return html`${block(
		"Campaign runs",
		html`${table(
			"Runs",
			[
				col("Trigger", "label"),
				col("People", "num"),
				col("Status", "status"),
				col("Until", "time"),
				col("Answer", "wide"),
			],
			view.runs.map((run) => ({
				cells: [
					words(run.trigger_id),
					run.audience,
					statusPill(run.status),
					fmt.time(run.expires_at),
					run.status === "prepared"
						? html`${act("run-approve", "Approve", { run_id: run.id })}${act("run-cancel", "Cancel", { run_id: run.id })}`
						: run.status === "approved"
							? act("run-cancel", "Cancel", { run_id: run.id })
							: "-",
				],
			})),
			"No run prepared.",
		)}<div class="desk-actions">${CAMPAIGNS.map((trigger_id) =>
			act("run-prepare", `Prepare: ${words(trigger_id)}`, { trigger_id }),
		)}</div>${typed("announcement", "Prepare an announcement", [["subject", "What is new"]])}`,
		"an approval covers one run, for seven days",
	)}${block(
		"Offers",
		html`${table(
			"Offer policies",
			[
				col("Kind", "label"),
				col("Version", "num"),
				col("Amount", "num"),
				col("Status", "status"),
				col("Answer", "status"),
			],
			view.policies.map((p) => ({
				cells: [
					words(p.kind),
					p.version,
					p.amount_minor === null ? "-" : fmt.money(p.amount_minor, p.currency),
					statusPill(p.status),
					p.status === "draft"
						? act("offer-activate", "Activate", { policy_id: p.id })
						: "-",
				],
			})),
			"No offer policy: nothing is ever offered.",
		)}${typed("offer-draft", "Draft an offer", [
			["kind", "referral_reward or repeat_customer"],
			["amount_minor", "Amount in cents, such as 2500"],
			["currency", "CAD"],
		])}`,
	)}${block(
		"Wording",
		html`${table(
			"Templates",
			[
				col("Trigger", "label"),
				col("Channel", "label"),
				col("Version", "num"),
				col("Text", "wide"),
				col("Status", "status"),
			],
			view.templates.map((t) => ({
				cells: [
					words(t.trigger_id),
					t.channel,
					t.version,
					t.body,
					t.status === "draft"
						? act("template-approve", "Approve", { template_id: t.id })
						: statusPill(t.status),
				],
			})),
			"No wording yet.",
		)}${typed("template-draft", "Draft wording", [
			["trigger_id", "Trigger, such as missed_call"],
			["channel", "sms or email", "sms"],
			["body", "{{business_name}}: ... Reply STOP to opt out."],
		])}`,
		"only an approved version is ever used",
	)}${block(
		"Settings",
		html`${table(
			"Settings",
			[col("Setting", "code"), col("Value", "wide")],
			view.settings.map((s) => ({ cells: [s.key, s.value ?? "not set"] })),
		)}${typed("setting", "Set", [
			["key", "Setting"],
			["value", "JSON value; empty to unset"],
		])}`,
	)}`;
}

export function followUpsPage(
	view: FollowUpsView,
	fmt: Formatter,
	running: Running,
): SafeHtml {
	return page({
		title: "Follow-ups",
		active: "/follow-ups",
		fmt,
		writes: true,
		body: html`${pagehead({
			eyebrow: "Follow-ups",
			title: "Follow-ups",
			tags: simulatedPill(outboxLabel(running.sending)),
			lede: "What is queued, what went to the local outbox, what waits for you, and what you record.",
		})}${clockStrip(running)}${outboxNote(running.sending)}${view.preview.switches_readable ? "" : note("The switches cannot be read, so every function is off.")}${act("run", "Run the engine now (simulated)")}${approvals(view)}${dryRun(view)}${queueAndOutbox(view, fmt, running.sending)}${wording(view, fmt)}${records(view, fmt)}`,
	});
}

export function outboxMessagePage(
	message: NonNullable<Awaited<ReturnType<typeof getOutboxMessage>>>,
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Simulated message",
		active: "/follow-ups",
		detail: true,
		fmt,
		body: html`${pagehead({
			eyebrow: "Outbox",
			title: "Simulated message",
			tags: simulatedPill(),
			lede: `${SIMULATED_LABEL}. This is the text that would have gone out.`,
		})}${block(
			"The message",
			html`<dl><dt>Function</dt><dd>${message.function_number ?? "-"}</dd><dt>Trigger</dt><dd>${words(message.trigger_id)}</dd><dt>Channel</dt><dd>${message.channel}</dd><dt>To</dt><dd>${message.to}</dd><dt>Written to the outbox</dt><dd>${fmt.time(message.at)}</dd><dt>Delivery</dt><dd>${SIMULATED_LABEL}</dd><dt>Text</dt><dd>${message.body}</dd></dl>`,
		)}`,
	});
}
