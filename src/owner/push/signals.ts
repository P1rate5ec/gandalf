import { createHash } from "node:crypto";
import type { PushLink } from "../../adapters/push/port.js";
import type { EventView } from "../../domain/owner_agent/surface.js";
import { listAnswers } from "../../services/office/quote_answers.js";
import { listOwnerAlerts } from "../../services/owner/owner_alerts.js";
import { phoneAskedTasks } from "../../services/owner/phone_push.js";
import { unseenOnlinePayments } from "../../services/payments/pay_links.js";
import { lowReviewsWaiting } from "../../services/reviews/views.js";
import {
	type ApprovalSources,
	phoneApprovals,
} from "../phone_api/approvals.js";

/*
 * OWNER ONLY (D-158). What may be pushed to the owner's phone, and the words it is pushed in.
 *
 * The words are fixed: a kind or a count, never a name, a phone number, an address, an amount, or
 * any text the model or a caller wrote. A lock screen is seen by whoever holds the phone, so the
 * notification only says that something waits; the app (behind its pairing) shows what.
 */

export type SignalKind =
	| "alert"
	| "approval"
	| "question"
	| "reminder"
	| "answer"
	| "brief"
	/** A customer accepted or asked about an estimate on its link (lane quotes, D-166). */
	| "estimate"
	/** A Google review of one or two stars that the owner has not looked at (D-167). */
	| "review"
	/** Money came in on a pay link (lane payments, D-182); the app shows how much and whether it was applied. */
	| "payment";

export interface Signal {
	/** `<kind>:<digest>`: the same thing always has the same key; no id is kept in the clear. */
	readonly key: string;
	readonly kind: SignalKind;
	/** An emergency call: time-sensitive. Nothing else is. */
	readonly urgent: boolean;
	/** Where a tap opens. */
	readonly link?: PushLink;
	/** Still open (counts toward the badge): alerts, approvals, questions. */
	readonly open: boolean;
}

export const PUSH_TITLE = "Gandalf";
export const PUSH_TITLE_URGENT = "Gandalf: urgent";
export const TEST_WORDS = "Test from Gandalf. Alerts reach this phone.";

const ONE: Readonly<Record<SignalKind, string>> = {
	alert: "An urgent call needs you.",
	approval: "Something is waiting for your OK.",
	question: "Gandalf has a question for you.",
	reminder: "You have a reminder.",
	answer: "Your answer is ready.",
	brief: "Your brief is ready.",
	estimate: "A customer answered an estimate.",
	review: "A low Google review needs you.",
	payment: "A payment came in online.",
};

/** Every body a push may carry, but for the count (`N`), as patterns. Tests hold every push to it. */
export const ALLOWED_BODIES: readonly RegExp[] = [
	...Object.values(ONE).map(
		(words) => new RegExp(`^${words.replaceAll(".", "\\.")}$`),
	),
	/^\d{1,3} things need you\.$/,
	/^Urgent: \d{1,3} things need you\.$/,
	new RegExp(`^${TEST_WORDS.replaceAll(".", "\\.")}$`),
];

/** The title and body of one push about these new things. */
export function wordsFor(fresh: readonly Signal[]): {
	title: string;
	body: string;
	urgent: boolean;
} {
	const urgent = fresh.some((s) => s.urgent);
	const title = urgent ? PUSH_TITLE_URGENT : PUSH_TITLE;
	const first = fresh[0];
	if (fresh.length === 1 && first !== undefined)
		return { title, body: ONE[first.kind], urgent };
	const n = Math.min(fresh.length, 999);
	return {
		title,
		body: urgent ? `Urgent: ${n} things need you.` : `${n} things need you.`,
		urgent,
	};
}

const digest = (raw: string): string =>
	createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 40);

export const keyOf = (kind: SignalKind, raw: string): string =>
	`${kind}:${digest(raw)}`;

/** A link id as the phone accepts it, or none. */
const linkId = (id: string): string | undefined =>
	/^[A-Za-z0-9:_-]{1,80}$/.test(id) ? id : undefined;

function link(tab: string, id?: string): PushLink {
	const safe = id === undefined ? undefined : linkId(id);
	return safe === undefined ? { tab } : { tab, id: safe };
}

/**
 * What is open for the owner now: alerts not yet acknowledged (urgent), approvals waiting for his
 * yes, the assistant's open questions, customers' answers on estimate links (D-166), low Google reviews he has not
 * looked at (D-167). A source that cannot be read adds nothing (it is tried again
 * on the next beat): one broken source never stops an urgent alert.
 */
export async function openSignals(sources: ApprovalSources): Promise<Signal[]> {
	const { services, surface } = sources;
	const [alerts, approvals, questions, answers, lowReviews, paidOnline] =
		await Promise.all([
			listOwnerAlerts(services, { unacknowledged: true }).catch(() => []),
			phoneApprovals(sources)
				.then((r) => r.approvals)
				.catch(() => []),
			surface.questions().catch(() => []),
			listAnswers(services, { unseen: true }).catch(() => []),
			lowReviewsWaiting(services).catch(() => []),
			unseenOnlinePayments(services).catch(() => []),
		]);
	return [
		...alerts.map(
			(a): Signal => ({
				key: keyOf("alert", a.id),
				kind: "alert",
				urgent: true,
				link: link("alerts", a.id),
				open: true,
			}),
		),
		...approvals.map(
			(a): Signal => ({
				key: keyOf("approval", a.id),
				kind: "approval",
				urgent: false,
				link: link("approve", a.id),
				open: true,
			}),
		),
		...questions.map(
			(q): Signal => ({
				key: keyOf("question", q.id),
				kind: "question",
				urgent: false,
				link: link("ask", q.id),
				open: true,
			}),
		),
		...answers.map(
			(a): Signal => ({
				key: keyOf("estimate", a.id),
				kind: "estimate",
				urgent: false,
				link: link("quotes", a.estimate_id),
				open: true,
			}),
		),
		...lowReviews.map(
			(r): Signal => ({
				key: keyOf("review", r.id),
				kind: "review",
				urgent: false,
				link: link("reviews", r.id),
				open: true,
			}),
		),
		...paidOnline.map(
			(p): Signal => ({
				key: keyOf("payment", p.link_id),
				kind: "payment",
				urgent: false,
				link: link("money", p.invoice_id),
				open: true,
			}),
		),
	];
}

/**
 * The assistant's events worth a push: a reminder, a brief or debrief, and the end of a task the
 * owner asked from the phone (so the answer can wait in his pocket). Approvals and questions come
 * from openSignals, not from here.
 */
export async function eventSignals(
	sources: ApprovalSources,
	events: readonly EventView[],
): Promise<Signal[]> {
	const finished = events.filter(
		(e) => e.kind === "task_finished" && e.task_id !== null,
	);
	const ids = [...new Set(finished.map((e) => e.task_id as string))];
	const phoneTasks = await phoneAskedTasks(sources.services, ids);
	const out: Signal[] = [];
	for (const e of events) {
		if (e.kind === "reminder")
			out.push({
				key: keyOf("reminder", String(e.id)),
				kind: "reminder",
				urgent: false,
				open: false,
			});
		else if (e.kind === "briefing" || e.kind === "debrief")
			out.push({
				key: keyOf("brief", String(e.id)),
				kind: "brief",
				urgent: false,
				open: false,
			});
		else if (
			e.kind === "task_finished" &&
			e.task_id !== null &&
			phoneTasks.has(e.task_id)
		)
			out.push({
				key: keyOf("answer", e.task_id),
				kind: "answer",
				urgent: false,
				// Push links only: the phone opens Ask with this task's answer.
				link: link("answer", e.task_id),
				open: false,
			});
	}
	return out;
}
