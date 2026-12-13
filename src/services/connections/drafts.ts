import { createHash } from "node:crypto";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { appointments, connectionDrafts } from "../../db/schema.js";
import {
	draftPayload,
	useIsOn,
	visitPayload,
} from "../../domain/connections/index.js";
import { recordAudit } from "../audit.js";
import type { ServiceDeps } from "../deps.js";
import type { ConnectionsKit } from "./kit.js";
import { connectionRow } from "./records.js";
import { problemWords, withToken } from "./tokens.js";

/*
 * What a connection prepares and waits for the owner's yes (D-157): a reply or a reminder for his
 * Gmail drafts, a visit for his calendar. Each is made once (its source key), kept with the exact
 * words shown and their SHA-256, and acted on only by a yes given to exactly those bytes, while
 * the use it needs is on. A yes makes a Gmail DRAFT, never a sent mail; the owner sends it himself.
 */

export type DraftKind = "gmail_reply" | "invoice_reminder" | "calendar_visit";

export const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

const DAYS_OPEN = 14;

export interface NewDraft {
	readonly connection: "gmail" | "calendar" | "quickbooks";
	readonly kind: DraftKind;
	readonly source_key: string;
	readonly title: string;
	readonly payload: string;
	readonly target: Record<string, unknown>;
	readonly money?: { minor: number; currency: string };
}

/** True when it was added; false when this source was drafted before (whatever became of it). */
export async function addDraft(
	deps: ServiceDeps,
	draft: NewDraft,
): Promise<boolean> {
	const now = deps.clock.now();
	const id = deps.ids.uuid();
	const made = await deps.db
		.insert(connectionDrafts)
		.values({
			id,
			connection: draft.connection,
			kind: draft.kind,
			state: "waiting",
			sourceKey: draft.source_key,
			title: draft.title.slice(0, 200),
			payload: draft.payload,
			payloadSha256: sha256(draft.payload),
			target: draft.target,
			amountMinor: draft.money?.minor ?? null,
			currency: draft.money?.currency ?? null,
			createdAt: now,
			expiresAt: new Date(now.getTime() + DAYS_OPEN * 86_400_000),
		})
		.onConflictDoNothing()
		.returning({ id: connectionDrafts.id });
	if (made.length === 0) return false;
	await recordAudit(deps.db, {
		actor_type: "system",
		action: "connection_draft_prepared",
		entity_type: "connection_draft",
		entity_id: id,
		data: { kind: draft.kind },
		at: now,
	});
	return true;
}

export interface WaitingDraft {
	readonly id: string;
	readonly connection: string;
	readonly kind: DraftKind;
	readonly title: string;
	readonly payload: string;
	readonly payload_sha256: string;
	readonly expires_at: Date;
	readonly created_at: Date;
	readonly money: { minor: number; currency: string } | null;
}

/** What waits now, oldest first: not expired, not being acted on. */
export async function waitingDrafts(
	deps: ServiceDeps,
): Promise<WaitingDraft[]> {
	const rows = await deps.db
		.select()
		.from(connectionDrafts)
		.where(
			and(
				eq(connectionDrafts.state, "waiting"),
				isNull(connectionDrafts.decidedAt),
				gt(connectionDrafts.expiresAt, deps.clock.now()),
			),
		)
		.orderBy(asc(connectionDrafts.createdAt))
		.limit(200);
	return rows.map((r) => ({
		id: r.id,
		connection: r.connection,
		kind: r.kind as DraftKind,
		title: r.title,
		payload: r.payload,
		payload_sha256: r.payloadSha256,
		expires_at: r.expiresAt,
		created_at: r.createdAt,
		money:
			r.amountMinor === null || r.currency === null
				? null
				: { minor: r.amountMinor, currency: r.currency },
	}));
}

export type DraftDecision =
	| { readonly outcome: "approved"; readonly note: string }
	| { readonly outcome: "declined" }
	| {
			readonly outcome:
				| "changed"
				| "expired"
				| "not_found"
				| "already_answered";
	  }
	| { readonly outcome: "refused"; readonly note: string }
	| { readonly outcome: "failed"; readonly note: string };

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The visit's words rebuilt from its target equal what was shown; a zone that is not one is not. */
function sameVisitPayload(
	shown: string,
	from: Parameters<typeof visitPayload>[0],
): boolean {
	try {
		return visitPayload(from) === shown;
	} catch {
		return false;
	}
}

async function settle(
	deps: ServiceDeps,
	id: string,
	state: "done" | "failed" | "declined" | "withdrawn",
	note: string,
	ref: string | null = null,
) {
	const now = deps.clock.now();
	await deps.db
		.update(connectionDrafts)
		.set({ state, decidedAt: now, resultNote: note, resultRef: ref })
		.where(eq(connectionDrafts.id, id));
	await recordAudit(deps.db, {
		actor_type: state === "withdrawn" ? "system" : "owner",
		action: `connection_draft_${state}`,
		entity_type: "connection_draft",
		entity_id: id,
		at: now,
	});
}

/**
 * The owner's answer to one draft, given to the hash of what he was shown. A decline needs no
 * connection. A yes needs the use on (Gmail "draft replies"; for a reminder QuickBooks "prepare
 * reminders" too; for a visit Calendar "add visits" and a calendar picked).
 */
export async function decideDraft(
	deps: ServiceDeps,
	kit: ConnectionsKit | undefined,
	input: { id: string; answer: "approve" | "decline"; shown_sha256: string },
): Promise<DraftDecision> {
	const [row] = await deps.db
		.select()
		.from(connectionDrafts)
		.where(eq(connectionDrafts.id, input.id));
	if (row === undefined) return { outcome: "not_found" };
	if (row.state !== "waiting" || row.decidedAt !== null)
		return { outcome: "already_answered" };
	if (
		row.payloadSha256 !== input.shown_sha256 ||
		sha256(row.payload) !== row.payloadSha256
	)
		return { outcome: "changed" };
	const now = deps.clock.now();
	if (row.expiresAt <= now) {
		await settle(deps, row.id, "withdrawn", "It waited too long.");
		return { outcome: "expired" };
	}
	if (input.answer === "decline") {
		const claimed = await claim(deps, row.id);
		if (!claimed) return { outcome: "already_answered" };
		await settle(deps, row.id, "declined", "You said no.");
		return { outcome: "declined" };
	}
	if (kit === undefined)
		return {
			outcome: "refused",
			note: "Connections are not set up in this program; approve it on the computer.",
		};
	const target = row.target;
	if (row.kind === "gmail_reply" || row.kind === "invoice_reminder") {
		const gmail = await connectionRow(deps.db, "gmail");
		if (!useIsOn(gmail, "draft_replies"))
			return {
				outcome: "refused",
				note: 'Gmail with "Draft replies" must be connected and on for this.',
			};
		if (
			row.kind === "invoice_reminder" &&
			!useIsOn(await connectionRow(deps.db, "quickbooks"), "draft_reminders")
		)
			return {
				outcome: "refused",
				note: 'QuickBooks with "Prepare overdue reminders" must be on for this.',
			};
		const to = str(target.to);
		const subject = str(target.subject);
		const body = str(target.body);
		// The draft is made from the target only when it is exactly the words shown.
		if (
			to === null ||
			subject === null ||
			body === null ||
			draftPayload(
				row.kind === "gmail_reply" ? "reply" : "reminder",
				to,
				subject,
				body,
			) !== row.payload
		)
			return { outcome: "changed" };
		if (!(await claim(deps, row.id))) return { outcome: "already_answered" };
		const made = await withToken(deps, kit, "gmail", (token) =>
			kit.gmail(token).createDraft({
				thread_id: str(target.thread_id),
				to,
				subject,
				body,
				in_reply_to: str(target.in_reply_to),
				references: str(target.references),
			}),
		);
		if (!made.ok) {
			const note = problemWords(made.code);
			await settle(deps, row.id, "failed", note);
			return { outcome: "failed", note };
		}
		const note =
			"It is in your Gmail drafts. Nothing was sent: open Gmail to send it.";
		await settle(deps, row.id, "done", note, made.value.draft_id);
		return { outcome: "approved", note };
	}
	// A visit for the calendar.
	const calendar = await connectionRow(deps.db, "calendar");
	const calendar_id = calendar?.settings.write_calendar;
	if (!useIsOn(calendar, "write_visits") || calendar_id === undefined)
		return {
			outcome: "refused",
			note: 'Google Calendar with "Add visits" must be on, with a calendar picked for visits.',
		};
	const appointment_id = str(target.appointment_id);
	const starts = str(target.starts_at);
	const ends = str(target.ends_at);
	const summary = str(target.summary);
	const description = str(target.description);
	if (
		appointment_id === null ||
		starts === null ||
		ends === null ||
		summary === null ||
		description === null
	)
		return { outcome: "changed" };
	const [visit] = await deps.db
		.select({
			status: appointments.status,
			starts_at: appointments.startsAt,
			ends_at: appointments.endsAt,
		})
		.from(appointments)
		.where(eq(appointments.id, appointment_id));
	if (
		visit === undefined ||
		visit.status !== "booked" ||
		visit.starts_at.toISOString() !== starts ||
		visit.ends_at.toISOString() !== ends
	) {
		await settle(
			deps,
			row.id,
			"withdrawn",
			"The visit was moved or cancelled since this was prepared.",
		);
		return { outcome: "changed" };
	}
	if (str(target.calendar_id) !== calendar_id) return { outcome: "changed" };
	// The event is made from the target only when it is exactly the words shown (review F-3,
	// D-161), as for Gmail: the payload is rebuilt from the stored target and compared.
	const location = str(target.location);
	const calendarName = str(target.calendar_name);
	const timezone = str(target.timezone);
	if (
		(target.location !== null && location === null) ||
		calendarName === null ||
		timezone === null ||
		!sameVisitPayload(row.payload, {
			calendar: calendarName,
			summary,
			description,
			location,
			starts_at: visit.starts_at,
			ends_at: visit.ends_at,
			timezone,
		})
	)
		return { outcome: "changed" };
	if (!(await claim(deps, row.id))) return { outcome: "already_answered" };
	const made = await withToken(deps, kit, "calendar", (token) =>
		kit.calendar(token).insertEvent(calendar_id, {
			summary,
			description,
			location,
			starts_at: visit.starts_at,
			ends_at: visit.ends_at,
		}),
	);
	if (!made.ok) {
		const note = problemWords(made.code);
		await settle(deps, row.id, "failed", note);
		return { outcome: "failed", note };
	}
	const note = "The visit is on your calendar.";
	await settle(deps, row.id, "done", note, made.value.event_id);
	return { outcome: "approved", note };
}

/** Takes the draft for this answer, so two answers can never both act. */
async function claim(deps: ServiceDeps, id: string): Promise<boolean> {
	const taken = await deps.db
		.update(connectionDrafts)
		.set({ decidedAt: deps.clock.now() })
		.where(
			and(
				eq(connectionDrafts.id, id),
				eq(connectionDrafts.state, "waiting"),
				isNull(connectionDrafts.decidedAt),
			),
		)
		.returning({ id: connectionDrafts.id });
	return taken.length === 1;
}
