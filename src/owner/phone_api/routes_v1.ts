import type { FastifyInstance } from "fastify";
import { sendingOf } from "../../domain/heartbeat/words.js";
import type { EventView } from "../../domain/owner_agent/surface.js";
import { functionsBoard } from "../../services/follow_ups/board.js";
import { setSwitch } from "../../services/follow_ups/owner_switches.js";
import { readBeats } from "../../services/heartbeats.js";
import { listTaskRows } from "../../services/inspection.js";
import { invoicesOfJob } from "../../services/office/invoices.js";
import { type CurrencyMoney, moneyView } from "../../services/office/money.js";
import { photosOfJob } from "../../services/office/photos.js";
import { listOwnerAlerts } from "../../services/owner/owner_alerts.js";
import {
	businessDay,
	contactThread,
	dayCounts,
	estimatesOfJob,
	inboxThreads,
	type JobRead,
	jobReads,
	owedInvoices,
	visitsBetween,
	waitingOffersByProduct,
} from "../../services/owner/phone_reads.js";
import { buildBriefing } from "../../services/owner_day/briefing.js";
import { listUnanswered } from "../../services/owner_day/unanswered.js";
import { unseenOnlinePayments } from "../../services/payments/pay_links.js";
import { settlePaymentEvents } from "../../services/payments/settle.js";
import { listStock } from "../../services/resale/stock.js";
import { type PhoneContext, send } from "./app.js";
import { decidePhoneApproval, phoneApprovals } from "./approvals.js";
import { automationOf } from "./automations.js";
import { ASK_STATES } from "./routes_ask.js";
import {
	afterQuery,
	askBody,
	decideBody,
	idParam,
	numberParam,
	switchBody,
} from "./schemas.js";
import {
	clean,
	cleanOrNull,
	iso,
	isoOrNull,
	type Money,
	money,
	moneyOrNull,
} from "./shapes.js";

/* The v1 routes of docs/mobile/api-contract.md, in its order. Each reads through an existing service. */

type Link = {
	tab:
		| "approve"
		| "inbox"
		| "jobs"
		| "money"
		| "ask"
		| "tasks"
		| "alerts"
		| "unanswered";
	id?: string;
};
interface NeedsYou {
	id: string;
	kind:
		| "approval"
		| "question"
		| "callback"
		| "lead"
		| "estimate"
		| "invoice"
		| "task"
		| "alert"
		| "unanswered";
	title: string;
	detail: string;
	at: string;
	link: Link;
}

const MAX_STEPS = 100;
/** `GET /events?after=0` answers only the events of the last this many ids. */
const RECENT_EVENTS = 50;
/** The most events in one answer; the next poll follows on from `last_id`. */
const MAX_EVENTS = 100;

/** The hour on the business's clock. */
function localHour(at: Date, timezone: string): number {
	try {
		const part = new Intl.DateTimeFormat("en-CA", {
			timeZone: timezone,
			hour: "numeric",
			hourCycle: "h23",
		})
			.formatToParts(at)
			.find((p) => p.type === "hour");
		return Number(part?.value ?? at.getUTCHours());
	} catch {
		return at.getUTCHours();
	}
}

export const greetingAt = (hour: number): string =>
	hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

export function jobSummary(job: JobRead) {
	return {
		id: job.id,
		title: clean(job.title ?? job.service_id?.replaceAll("_", " ") ?? "Job"),
		contact: cleanOrNull(job.contact),
		stage: job.status,
		next_date: isoOrNull(job.next_date),
		value:
			job.value === null ? null : money(job.value.minor, job.value.currency),
	};
}

export function eventOf(row: EventView): {
	id: number;
	kind: string;
	speak: string;
	link?: Link;
} {
	const link: Link | undefined = row.kind.startsWith("approval")
		? { tab: "approve" }
		: row.task_id !== null
			? { tab: "ask", id: row.task_id }
			: undefined;
	return {
		id: row.id,
		kind: row.kind,
		speak: clean(row.speak),
		...(link === undefined ? {} : { link }),
	};
}

/** Of one currency's money: overdue is every age but "not due"; unknown stays null. */
function overdueOf(c: CurrencyMoney): number | null {
	let total = 0;
	for (const [age, sum] of Object.entries(c.owed)) {
		if (age === "not_due") continue;
		if (sum === null) return null;
		total += sum;
	}
	return total;
}

export function registerV1(app: FastifyInstance, ctx: PhoneContext): void {
	const { services, surface } = ctx;
	const timezone = () => services.config.locale.timezone ?? "UTC";
	const sources = {
		services,
		surface,
		messages: ctx.messages,
		connections: ctx.connections,
	};

	app.get("/me", async (req) => {
		const now = services.clock.now();
		const beats = await readBeats(services);
		// Real sending is claimed only when the delivery worker says, freshly, that it is on
		// (invariant 9, review m3): never run, off, silent, unreadable or ahead are all "not on".
		const sending = sendingOf(beats.worker, now);
		const simulation = sending !== "on";
		return {
			device_id: req.device?.id ?? "",
			device_name: req.device?.name ?? "",
			business: {
				name:
					services.config.business.spoken_name ??
					services.config.business.name ??
					null,
				timezone: timezone(),
				phone: null,
			},
			simulation,
			sending,
			drivers: surface.drivers.map((d) => ({ name: d.name, state: d.state })),
		};
	});

	app.get("/today", async () => {
		// D-182: a provider's events are applied first, so a payment shows without anyone asking.
		await settlePaymentEvents(services).catch(() => undefined);
		const now = services.clock.now();
		const day = businessDay(services) ?? {
			start: new Date(now.getTime() - (now.getTime() % 86_400_000)),
			end: new Date(now.getTime() - (now.getTime() % 86_400_000) + 86_400_000),
		};
		const [
			brief,
			{ approvals },
			questions,
			tasks,
			visits,
			counts,
			owed,
			alerts,
			unanswered,
			paidOnline,
		] = await Promise.all([
			buildBriefing(services, "briefing"),
			phoneApprovals(sources),
			surface.questions().catch(() => []),
			listTaskRows(services),
			visitsBetween(services, day.start, day.end),
			dayCounts(services, day),
			owedInvoices(services),
			listOwnerAlerts(services, { unacknowledged: true }),
			listUnanswered(services),
			unseenOnlinePayments(services),
		]);
		const needs: NeedsYou[] = [
			...approvals.map((a) => ({
				id: a.id,
				kind: "approval" as const,
				title: a.title,
				detail: a.summary,
				at: a.expires_at ?? iso(now),
				link: { tab: "approve" as const, id: a.id },
			})),
			...alerts.map((a) => ({
				id: `alert:${a.id}`,
				kind: "alert" as const,
				title:
					a.kind === "emergency"
						? "An urgent call needs you"
						: "An alert needs you",
				detail: "Not acknowledged yet.",
				at: iso(a.createdAt),
				link: { tab: "alerts" as const, id: a.id },
			})),
			...questions.map((q) => ({
				id: `question:${q.id}`,
				kind: "question" as const,
				title: "Your assistant asks",
				detail: clean(q.question),
				at: iso(now),
				link: { tab: "ask" as const, id: q.id },
			})),
			...tasks
				.filter((t) => t.status === "open" || t.status === "in_progress")
				.map((t) => ({
					id: `task:${t.id}`,
					kind:
						t.kind === "callback" || t.kind === "urgent"
							? ("callback" as const)
							: ("task" as const),
					title: clean(t.title),
					detail: cleanOrNull(t.body) ?? "",
					at: iso(t.created_at),
					link: { tab: "tasks" as const, id: t.id },
				})),
			...unanswered.map((q) => ({
				id: `unanswered:${q.id}`,
				kind: "unanswered" as const,
				title: "Callers asked what nobody has answered",
				detail: clean(
					`${q.label} (${q.count} ${q.count === 1 ? "time" : "times"})`,
				),
				at: iso(q.last_at),
				link: { tab: "unanswered" as const, id: q.id },
			})),
			// D-181: money that came in on a pay link, until the owner opens the invoice.
			...paidOnline.map((p) => ({
				id: `pay_link:${p.link_id}`,
				kind: "invoice" as const,
				title: p.applied
					? `Invoice ${p.number} was paid online`
					: `An online payment for invoice ${p.number} needs you`,
				detail: p.applied
					? "Recorded on the invoice."
					: "Not put on the invoice: open it to see why.",
				at: iso(p.settled_at ?? now),
				link: { tab: "money" as const, id: p.invoice_id },
			})),
			...owed
				.filter((i) => i.overdue)
				.map((i) => ({
					id: `invoice:${i.id}`,
					kind: "invoice" as const,
					title: `Invoice ${i.number} is overdue`,
					detail: clean(i.contact_name ?? ""),
					at: iso(i.due_at ?? now),
					link: { tab: "money" as const, id: i.id },
				})),
		].slice(0, 100);
		return {
			greeting: greetingAt(localHour(now, timezone())),
			brief: clean(brief.words),
			// Approved messages unsent past the threshold: a count and the oldest age, no more.
			sending_stalled:
				brief.sending_stalled === undefined
					? null
					: {
							count: brief.sending_stalled.count,
							oldest_minutes: brief.sending_stalled.oldest_minutes,
						},
			needs_you: needs,
			appointments: visits
				.filter((v) => v.status === "booked")
				.map((v) => ({
					id: v.id,
					contact: clean(v.contact ?? "Someone without a name"),
					what: clean(v.purpose ?? "Visit"),
					starts_at: iso(v.starts_at),
					address: cleanOrNull(v.address),
				})),
			counts: {
				calls_today: counts.calls_today,
				new_leads: counts.new_leads,
				approvals: approvals.length,
				unpaid_invoices: counts.unpaid_invoices,
				alerts: alerts.length,
				unanswered: unanswered.length,
			},
		};
	});

	app.get("/inbox", async () => ({
		threads: (await inboxThreads(services)).map((t) => ({
			contact_id: t.contact_id,
			name: cleanOrNull(t.name),
			phone: t.phone,
			last_channel: t.last.channel,
			last_text: clean(t.last.text),
			last_at: iso(t.last.at),
			// No read marks are kept yet: unread means the last word is the customer's.
			unread: t.needs_reply,
			needs_reply: t.needs_reply,
		})),
	}));

	app.get<{ Params: { contact_id: string } }>(
		"/inbox/:contact_id",
		async (req, reply) => {
			const thread = await contactThread(services, req.params.contact_id);
			if (thread === undefined)
				return send(reply, 404, "not_found", "There is no such contact.");
			const { contact } = thread;
			return {
				contact: {
					id: contact.id,
					name: cleanOrNull(contact.name),
					phone: contact.phone,
					email: contact.email,
					address: cleanOrNull(contact.address),
				},
				items: thread.items.map((item) => ({
					id: item.id,
					channel: item.channel,
					direction: item.direction,
					text: clean(item.text),
					at: iso(item.at),
					...(item.state === undefined ? {} : { state: item.state }),
				})),
				open_jobs: (
					await jobReads(services, { contact_id: contact.id, open_only: true })
				).map(jobSummary),
			};
		},
	);

	app.get("/approvals", async () => {
		const { approvals, failed } = await phoneApprovals(sources);
		return {
			approvals,
			...(failed.length === 0 ? {} : { unreadable: failed }),
		};
	});

	app.post<{ Params: { id: string } }>("/approvals/:id", async (req, reply) => {
		const body = decideBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Say approve or decline, with what you saw.",
			);
		const decided = await decidePhoneApproval(sources, {
			id: req.params.id,
			...body.data,
		});
		if ("outcome" in decided) return { outcome: decided.outcome };
		switch (decided.refused) {
			case "not_found":
				return send(reply, 404, "not_found", "There is no such approval.");
			case "already_answered":
				return send(
					reply,
					409,
					"already_answered",
					"This was already answered.",
				);
			case "holds_card":
				return send(
					reply,
					409,
					"holds_card",
					"These words hold a card number. Answer this on the computer.",
				);
			case "unavailable":
				return send(
					reply,
					503,
					"unavailable",
					"This cannot be answered right now.",
				);
		}
	});

	app.post("/ask", async (req, reply) => {
		const body = askBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Type what you want, up to 8000 characters.",
			);
		const made = await surface.submit(
			body.data.text,
			"owner_phone",
			body.data.conversation_id,
		);
		if (!made.ok)
			return made.code === "off"
				? send(
						reply,
						503,
						"assistant_off",
						"The assistant is off on the computer.",
					)
				: send(reply, 409, made.code, "The assistant could not take this now.");
		const task = await surface.task(made.task_id);
		return {
			task_id: made.task_id,
			conversation_id: task?.conversation_id ?? null,
		};
	});

	app.get<{ Params: { id: string } }>("/ask/:id", async (req, reply) => {
		const id = idParam.safeParse(req.params);
		const task = id.success ? await surface.task(id.data.id) : undefined;
		if (task === undefined)
			return send(reply, 404, "not_found", "There is no such request.");
		return {
			task_id: task.id,
			conversation_id: task.conversation_id,
			state: ASK_STATES.has(task.state) ? task.state : "failed",
			reply: cleanOrNull(task.final_text),
			steps: task.steps.slice(-MAX_STEPS).map((s) => ({
				kind: s.kind,
				text: clean(s.tool === null ? s.text : `${s.tool}: ${s.text}`),
				at: iso(s.at),
			})),
		};
	});

	app.post<{ Params: { id: string } }>("/ask/:id/stop", async (req) => {
		const id = idParam.safeParse(req.params);
		return { stopped: id.success ? await surface.stop(id.data.id) : false };
	});

	app.get("/jobs", async () => ({
		jobs: (await jobReads(services)).map(jobSummary),
	}));

	app.get<{ Params: { id: string } }>("/jobs/:id", async (req, reply) => {
		const [job] = await jobReads(services, { id: req.params.id });
		if (job === undefined)
			return send(reply, 404, "not_found", "There is no such job.");
		const [ests, bills, photos] = await Promise.all([
			estimatesOfJob(services, job.id),
			invoicesOfJob(services, job.id),
			photosOfJob(services, job.id),
		]);
		return {
			...jobSummary(job),
			address: cleanOrNull(job.address),
			notes: job.events.map(
				(e) => `${e.kind.replaceAll("_", " ")} ${iso(e.at)}`,
			),
			estimates: ests.map((e) => ({
				id: e.id,
				number: String(e.number),
				total: money(e.total_minor, e.currency),
				state: e.state,
			})),
			invoices: bills.map((i) => ({
				id: i.id,
				number: String(i.number),
				total: money(i.total_minor, i.currency),
				balance: money(i.due_minor, i.currency),
				state: i.state,
				due_at: isoOrNull(i.due_at),
			})),
			photos: photos.map((p) => ({
				id: p.id,
				caption: cleanOrNull(p.caption),
				at: iso(p.created_at),
			})),
		};
	});

	app.get("/money", async () => {
		const view = await moneyView(services);
		const wanted = services.config.locale.currency;
		const c =
			view.currencies.find((one) => one.currency === wanted) ??
			view.currencies[0];
		const currency = c?.currency ?? wanted ?? null;
		const sum = (minor: number | null): Money | null =>
			currency === null ? null : moneyOrNull(minor, currency);
		const owed = await owedInvoices(services);
		return {
			owed_to_you: c === undefined ? sum(0) : sum(c.owed_total),
			overdue: c === undefined ? sum(0) : sum(overdueOf(c)),
			paid_this_month: c === undefined ? sum(0) : sum(c.received_this_month),
			invoices: owed.map((i) => ({
				id: i.id,
				number: String(i.number),
				contact: cleanOrNull(i.contact_name),
				balance: money(i.due_minor, i.currency),
				due_at: isoOrNull(i.due_at),
				overdue: i.overdue,
			})),
		};
	});

	app.get("/stock", async () => {
		const rows = await listStock(services);
		const offers = await waitingOffersByProduct(
			services,
			rows.flatMap((r) =>
				r.item.productId === null ? [] : [r.item.productId],
			),
		);
		return {
			items: rows.map(({ item, product }) => ({
				id: item.id,
				title: clean(item.title ?? product?.name ?? "Untitled item"),
				state: item.state,
				asking: moneyOrNull(product?.listPriceCents, product?.currency),
				offers: item.productId === null ? 0 : (offers.get(item.productId) ?? 0),
			})),
		};
	});

	const board = () => functionsBoard(services, { now: services.clock.now() });
	app.get("/automations", async () => ({
		automations: (await board()).map(automationOf),
	}));

	app.post<{ Params: { number: string } }>(
		"/automations/:number/switch",
		async (req, reply) => {
			const params = numberParam.safeParse(req.params);
			const body = switchBody.safeParse(req.body);
			if (!params.success)
				return send(reply, 404, "not_found", "There is no such automation.");
			if (!body.success)
				return send(reply, 400, "bad_request", "Say on or off.");
			const set = await setSwitch(services, {
				function_number: params.data.number,
				enabled: body.data.on,
			});
			if (!set.ok) return send(reply, 404, "not_found", set.error.message);
			const row = (await board()).find((r) => r.number === params.data.number);
			return row === undefined
				? send(reply, 404, "not_found", "There is no such automation.")
				: automationOf(row);
		},
	);

	app.get("/events", async (req, reply) => {
		const query = afterQuery.safeParse(req.query);
		if (!query.success)
			return send(reply, 400, "bad_request", "after must be an event id.");
		const { after } = query.data;
		const newest = await surface.last_event_id();
		// No cursor: start from now, no backlog.
		if (after === undefined) return { events: [], last_id: newest };
		// A cursor past the newest id (the database was replaced): start again from now.
		if (after > newest) return { events: [], last_id: newest };
		// after=0: only the recent window (the last RECENT_EVENTS ids), never the whole backlog.
		const from = after === 0 ? Math.max(0, newest - RECENT_EVENTS) : after;
		const rows = (await surface.events(from)).slice(0, MAX_EVENTS);
		return {
			events: rows.map(eventOf),
			last_id: rows.at(-1)?.id ?? from,
		};
	});

	// Review m4: says what was stopped here and what waits on another process, never a bare yes.
	app.post("/stop-everything", async () => {
		const { stopped_here, pending_elsewhere } = await surface.stopEverything();
		return {
			// Kept for apps from before 2026-12-13: control here ended and every stop was asked.
			stopped: true as const,
			stopped_here,
			pending_elsewhere,
		};
	});
}
