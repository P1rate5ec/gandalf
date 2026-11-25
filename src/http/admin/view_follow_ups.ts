import { ownerSentence } from "../../domain/design/owner_words.js";
import type {
	FollowUpsView,
	getOutboxMessage,
} from "../../services/follow_ups/console.js";
import {
	block,
	col,
	note,
	pagehead,
	said,
	stack,
	statusPill,
	table,
	text,
	words,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page, SENDING_LINE } from "./layout.js";
import { recordByHand } from "./view_follow_ups_details.js";
import {
	buttonForm,
	deliveryNote,
	SIMULATED_LABEL,
	simulatedPill,
} from "./view_functions.js";

const act = (
	name: string,
	label: string,
	fields: Readonly<Record<string, string>> = {},
	look: "" | "primary" = "",
) => buttonForm(`/follow-ups/${name}`, label, fields, look);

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
				col("Why", "label"),
				col("To", "contact"),
				col("Message", "wide"),
				col("Answer", "status"),
			],
			view.waiting.map((row) => ({
				cells: [
					words(row.trigger_id),
					row.to,
					row.body === null
						? "The message cannot be built now."
						: said(row.body),
					html`${
						row.payload_sha256 === null || row.body === null
							? ""
							: act(
									"send-approve",
									"Approve",
									{
										queue_id: row.id,
										payload_sha256: row.payload_sha256,
									},
									"primary",
								)
					}${act("send-decline", "Decline", { queue_id: row.id })}`,
				],
			})),
			"Nothing is waiting.",
		),
		"one message at a time, for 24 hours",
	);
}

/** "setting.quiet_hours" is a place in the settings; the owner reads the setting's name. */
const factName = (fact: string): string =>
	words(fact.slice(fact.lastIndexOf(".") + 1));

function dryRun(view: FollowUpsView): SafeHtml {
	const blocked = view.preview.blocked.map((b) => ({
		cells: [
			words(b.trigger_id),
			"-",
			"cannot be made",
			`not set: ${b.facts.map(factName).join(", ")}`,
		],
	}));
	const entries = view.preview.entries.map((e) => ({
		cells: [
			words(e.trigger_id),
			e.recipient ?? "-",
			e.outcome === "send" ? "would be made" : words(e.outcome),
			e.reason === null
				? "-"
				: ownerSentence(
						e.detail === null ? e.reason : `${e.reason}: ${e.detail}`,
					),
		],
	}));
	return block(
		"What would go out now",
		table(
			"What would go out now, and why not",
			[
				col("Why", "label"),
				col("To", "contact"),
				col("Outcome", "label"),
				col("Reason", "wide"),
			],
			[...entries, ...blocked],
			"Nothing is due.",
		),
		view.preview.more ? "the first ones only" : undefined,
	);
}

function queueAndOutbox(view: FollowUpsView, fmt: Formatter): SafeHtml {
	return html`${block(
		"Messages made",
		table(
			"Messages made",
			[
				col("When", "time"),
				col("No.", "num"),
				col("Why", "label"),
				col("To", "contact"),
				col("Delivery", "status"),
				col("Message", "label"),
			],
			view.outbox.map((row) => ({
				cells: [
					fmt.time(row.at),
					row.function_number ?? "-",
					words(row.trigger_id),
					row.to,
					simulatedPill(),
					html`<a href="/follow-ups/outbox/${row.id}">open</a>`,
				],
			})),
			"No message has been made yet.",
		),
	)}${block(
		"Waiting to go",
		table(
			"Waiting to go",
			[
				col("Due", "time"),
				col("No.", "num"),
				col("Why", "label"),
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
					row.state === "sent" ? SIMULATED_LABEL : words(row.state),
					row.reason === null ? "-" : ownerSentence(row.reason),
				],
			})),
			"Nothing is waiting to go.",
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
		)}`,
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
		)}`,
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
		)}`,
	)}`;
}

function wording(view: FollowUpsView, fmt: Formatter): SafeHtml {
	return html`${block(
		"Messages to many people",
		html`${table(
			"Messages to many people",
			[
				col("Why", "label"),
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
						? html`${act("run-approve", "Approve", { run_id: run.id }, "primary")}${act("run-cancel", "Cancel", { run_id: run.id })}`
						: run.status === "approved"
							? act("run-cancel", "Cancel", { run_id: run.id })
							: "-",
				],
			})),
			"None prepared.",
		)}<div class="desk-actions">${CAMPAIGNS.map((trigger_id) =>
			act("run-prepare", `Prepare: ${words(trigger_id)}`, { trigger_id }),
		)}</div>`,
		"a yes covers one of these, for seven days",
	)}${block(
		"Offers",
		html`${table(
			"Offers",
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
			"None: nothing is ever offered.",
		)}`,
	)}${block(
		"Wording",
		html`${table(
			"Templates",
			[
				col("Why", "label"),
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
					said(t.body),
					t.status === "draft"
						? act(
								"template-approve",
								"Approve",
								{ template_id: t.id },
								"primary",
							)
						: statusPill(t.status),
				],
			})),
			"No wording yet.",
		)}`,
		"only an approved version is ever used",
	)}`;
}

export function followUpsPage(view: FollowUpsView, fmt: Formatter): SafeHtml {
	return page({
		title: "Waiting and sent",
		active: "/follow-ups",
		fmt,
		body: html`${pagehead({
			title: "Waiting and sent",
			lede: "What waits for your yes, what is waiting to go, and what was made.",
		})}${deliveryNote()}${view.preview.switches_readable ? "" : note("The switches cannot be read, so every message is off.")}${act("run", "Check now what is due")}${approvals(view)}${dryRun(view)}${queueAndOutbox(view, fmt)}${wording(view, fmt)}${records(view, fmt)}${recordByHand(view)}`,
	});
}

export function outboxMessagePage(
	message: NonNullable<Awaited<ReturnType<typeof getOutboxMessage>>>,
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Message",
		active: "/follow-ups",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: "Message",
			tags: simulatedPill(),
			lede: SENDING_LINE,
		})}${block(
			"The message",
			html`<dl class="facts"><dt>Automatic message</dt><dd>${message.function_number === null ? "-" : `number ${message.function_number}`}</dd><dt>Why</dt><dd>${words(message.trigger_id)}</dd><dt>By</dt><dd>${words(message.channel)}</dd><dt>To</dt><dd>${message.to}</dd><dt>Made</dt><dd class="when">${fmt.time(message.at)}</dd><dt>Delivery</dt><dd>${SIMULATED_LABEL}</dd><dt>Words</dt><dd>${said(message.body)}</dd></dl>`,
		)}`,
	});
}
