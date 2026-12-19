import { and, asc, desc, eq, gt, inArray, isNull, max, or } from "drizzle-orm";
import {
	calls,
	callTurns,
	contacts,
	LIVE_LINE_MAX_CHARS,
	type LiveRequestKind,
	type LiveRequestVia,
	leads,
	liveCallRequestOutcomes,
	liveCallRequests,
	pendingActions,
	productRequests,
	tasks,
} from "../../db/schema.js";
import { FactLedger } from "../../domain/safety/fact_ledger.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { ownerLineProblem } from "../../domain/safety/owner_line.js";
import { HELD_CHAT_IDLE_MS } from "../../domain/shared/chat_hold.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { WEB_CHAT_PROVIDER } from "../../domain/shared/web_forms.js";
import { recordAudit } from "../audit.js";
import {
	isUuid,
	type ServiceDeps,
	SQLSTATE_UNIQUE_VIOLATION,
	sqlState,
} from "../deps.js";
import { upsertTaskForCall } from "../tasks.js";

/*
 * OWNER ONLY (D-165; services/office is an owner folder, read by the phone API and the inspection
 * pages, never by public code). The live call feed: the calls and chats the receptionist is in right now,
 * their words so far, what the caller seems to want (made by code from what the call has stored:
 * leads, read-backs waiting, tasks, stock asked about; never by a model), and the owner's word
 * into them. His word is a row in live_call_requests (src/db/schema_live.ts), which the brain reads
 * at the call's next turn: this file never reaches the brain, and the brain never imports this.
 * A line is checked here as the brain checks it (no card, no control character, no figure the
 * call has not confirmed: the spoken-claims guard with an empty ledger, so stricter), and again by
 * the brain before it is said.
 */

/** A call with no new turn for this long is not shown as live (the brain's idle limit). */
export const LIVE_IDLE_MS = 15 * 60_000;
/**
 * Nothing older than this is live, whatever its row says (a row the brain never closed).
 * D-176: a web chat the owner holds is the exception: it is live while its last turn is younger
 * than HELD_CHAT_IDLE_MS, however long ago it began (the brain keeps it for as long).
 */
export const LIVE_MAX_AGE_MS = 2 * 60 * 60_000;
const MAX_LIVE = 50;
const MAX_TURNS = 200;

export type LiveChannel = "call" | "web_chat" | "sms";

export interface LiveCallSummary {
	readonly id: string;
	readonly channel: LiveChannel;
	readonly started_at: Date;
	readonly last_at: Date;
	readonly from: string | null;
	readonly contact_id: string | null;
	readonly contact: string | null;
	readonly urgent: boolean;
	readonly simulated: boolean;
	readonly intent: string;
	readonly taken_over: boolean;
}

export interface LiveTurn {
	readonly seq: number;
	readonly role: "caller" | "assistant";
	readonly text: string;
	readonly at: Date;
}

export interface LiveRequestView {
	readonly id: string;
	readonly kind: LiveRequestKind;
	readonly text: string | null;
	readonly at: Date;
	/** waiting: not reached yet; not_reached: the call ended first. */
	readonly state: "waiting" | "said" | "refused" | "not_reached";
	readonly reason: string | null;
}

export interface LiveCallView extends LiveCallSummary {
	readonly live: boolean;
	readonly ended_at: Date | null;
	readonly intent_lines: readonly string[];
	readonly turns: readonly LiveTurn[];
	/** The highest seq returned; poll again with it as `after`. */
	readonly last_seq: number;
	readonly requests: readonly LiveRequestView[];
	readonly can: {
		readonly callback: boolean;
		readonly say: boolean;
		readonly take_over: boolean;
		readonly hand_back: boolean;
	};
}

export type LiveRefusal =
	| { code: "not_found" }
	| { code: "not_live" }
	| { code: "not_chat" }
	| { code: "no_number" }
	| { code: "already_asked" }
	| { code: "not_held" }
	| { code: "bad_words"; reason: string };

export const channelOf = (provider: string): LiveChannel =>
	provider === WEB_CHAT_PROVIDER
		? "web_chat"
		: provider === "text_sms"
			? "sms"
			: "call";

const TOOL_WORDS: Readonly<Record<string, string>> = {
	book_appointment: "booking a visit",
	reschedule_appointment: "moving a visit",
	cancel_appointment: "cancelling a visit",
	request_callback: "a call back",
	save_caller_details: "their details",
	create_lead: "a new job",
};

const plain = (name: string): string =>
	TOOL_WORDS[name] ?? name.replace(/_/g, " ");

/** What the caller seems to want, in order of weight. Code's words from stored records. */
async function intentLines(
	deps: ServiceDeps,
	call_id: string,
	urgent: boolean,
): Promise<string[]> {
	const out: string[] = [];
	if (urgent)
		out.push("Emergency words were heard. The safety script was read.");
	const waiting = await deps.db
		.select({ tool: pendingActions.toolName })
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.status, "proposed"),
			),
		)
		.orderBy(desc(pendingActions.createdAt))
		.limit(3);
	for (const row of waiting)
		out.push(`Reading back ${plain(row.tool)}; waiting for their yes.`);
	const lead = await deps.db
		.select({ kind: leads.kind, job: leads.jobType, where: leads.locationText })
		.from(leads)
		.where(eq(leads.callId, call_id))
		.orderBy(desc(leads.updatedAt))
		.limit(2);
	for (const row of lead) {
		const what =
			row.job !== null && row.job.trim() !== ""
				? row.job.trim()
				: row.kind === "product"
					? "something we sell"
					: row.kind === "construction"
						? "construction work"
						: "a general question";
		out.push(
			`Wants ${clip(what, 80)}${row.where !== null && row.where.trim() !== "" ? ` at ${clip(row.where.trim(), 80)}` : ""}.`,
		);
	}
	const asked = await deps.db
		.select({ id: productRequests.id })
		.from(productRequests)
		.where(eq(productRequests.callId, call_id))
		.limit(1);
	if (asked.length > 0) out.push("Asked about something in stock.");
	const open = await deps.db
		.select({ kind: tasks.kind })
		.from(tasks)
		.where(and(eq(tasks.callId, call_id), eq(tasks.status, "open")))
		.limit(5);
	if (open.some((t) => t.kind === "callback"))
		out.push("A call back is noted.");
	return out.map((line) => redactCardNumbers(line).text);
}

const clip = (text: string, n: number): string =>
	text.length <= n ? text : `${text.slice(0, n - 1)}…`;

/** Which requests were carried out, and whether the owner holds the chat now. */
async function requestsOf(
	deps: ServiceDeps,
	call_id: string,
	/** Whether the call is over, given whether the owner holds it (a held chat lives longer). */
	isEnded: (held: boolean) => boolean,
): Promise<{
	views: LiveRequestView[];
	/** The brain has put the owner in the chat (a take-over it carried out, not handed back). */
	held: boolean;
	/** The owner asked to hold it: his last take-over or hand-back not refused, said or waiting. */
	holding: boolean;
	wrapUp: boolean;
}> {
	const rows = await deps.db
		.select({
			id: liveCallRequests.id,
			kind: liveCallRequests.kind,
			text: liveCallRequests.text,
			at: liveCallRequests.createdAt,
			outcome: liveCallRequestOutcomes.outcome,
			reason: liveCallRequestOutcomes.reason,
		})
		.from(liveCallRequests)
		.leftJoin(
			liveCallRequestOutcomes,
			eq(liveCallRequestOutcomes.requestId, liveCallRequests.id),
		)
		.where(eq(liveCallRequests.callId, call_id))
		.orderBy(asc(liveCallRequests.createdAt), asc(liveCallRequests.id))
		.limit(100);
	let held = false;
	for (const row of rows)
		if (row.outcome === "said" && row.kind === "take_over") held = true;
		else if (row.outcome === "said" && row.kind === "hand_back") held = false;
	const ended = isEnded(held);
	let holding = false;
	let wrapUp = false;
	const views = rows.map((row): LiveRequestView => {
		const state =
			row.outcome === "said"
				? "said"
				: row.outcome === "refused"
					? "refused"
					: row.outcome === "ended_first" || ended
						? "not_reached"
						: "waiting";
		if (state === "said" || state === "waiting") {
			if (row.kind === "take_over") holding = true;
			if (row.kind === "hand_back") holding = false;
		}
		if (row.kind === "wrap_up") wrapUp = true;
		return {
			id: row.id,
			kind: row.kind,
			text: row.text === null ? null : redactCardNumbers(row.text).text,
			at: row.at,
			state,
			reason: row.reason,
		};
	});
	return { views, held, holding, wrapUp };
}

interface CallRow {
	id: string;
	provider: string;
	startedAt: Date;
	endedAt: Date | null;
	fromE164: string | null;
	contactId: string | null;
	urgent: boolean;
	isSimulated: boolean;
	direction: string;
	contact: string | null;
}

async function callRows(
	deps: ServiceDeps,
	where: ReturnType<typeof and>,
): Promise<CallRow[]> {
	return deps.db
		.select({
			id: calls.id,
			provider: calls.provider,
			startedAt: calls.startedAt,
			endedAt: calls.endedAt,
			fromE164: calls.fromE164,
			contactId: calls.contactId,
			urgent: calls.urgent,
			isSimulated: calls.isSimulated,
			direction: calls.direction,
			contact: contacts.fullName,
		})
		.from(calls)
		.leftJoin(contacts, eq(contacts.id, calls.contactId))
		.where(where)
		.orderBy(desc(calls.startedAt))
		.limit(MAX_LIVE);
}

async function lastActivity(
	deps: ServiceDeps,
	ids: readonly string[],
): Promise<Map<string, Date>> {
	if (ids.length === 0) return new Map();
	const rows = await deps.db
		.select({ id: callTurns.callId, at: max(callTurns.createdAt) })
		.from(callTurns)
		.where(inArray(callTurns.callId, [...ids]))
		.groupBy(callTurns.callId);
	return new Map(
		rows.flatMap((row) => (row.at === null ? [] : [[row.id, row.at]])),
	);
}

/** Whether the owner holds this chat now; a call that is not a web chat is never held. */
const heldNow = async (deps: ServiceDeps, row: CallRow): Promise<boolean> =>
	channelOf(row.provider) === "web_chat" &&
	(await requestsOf(deps, row.id, () => false)).held;

const isLive = (row: CallRow, last: Date, now: number, held = false): boolean =>
	row.endedAt === null &&
	(held && channelOf(row.provider) === "web_chat"
		? now - last.getTime() < HELD_CHAT_IDLE_MS
		: now - row.startedAt.getTime() <= LIVE_MAX_AGE_MS &&
			now - last.getTime() <= LIVE_IDLE_MS);

async function summaryOf(
	deps: ServiceDeps,
	row: CallRow,
	last: Date,
	held: boolean,
): Promise<LiveCallSummary & { intent_lines: string[] }> {
	const intent_lines = await intentLines(deps, row.id, row.urgent);
	return {
		id: row.id,
		channel: channelOf(row.provider),
		started_at: row.startedAt,
		last_at: last,
		from: row.fromE164,
		contact_id: row.contactId,
		contact: row.contact,
		urgent: row.urgent,
		simulated: row.isSimulated,
		intent: intent_lines[0] ?? "Not clear yet.",
		intent_lines,
		taken_over: held,
	};
}

/** The calls and chats in progress now, newest first. */
export async function listLiveCalls(
	deps: ServiceDeps,
): Promise<LiveCallSummary[]> {
	const now = deps.clock.now().getTime();
	const rows = await callRows(
		deps,
		and(
			isNull(calls.endedAt),
			eq(calls.direction, "inbound"),
			// D-176: a chat the owner holds may have begun longer ago (isLive decides).
			or(
				gt(calls.startedAt, new Date(now - LIVE_MAX_AGE_MS)),
				eq(calls.provider, WEB_CHAT_PROVIDER),
			),
		),
	);
	const last = await lastActivity(
		deps,
		rows.map((r) => r.id),
	);
	const out: LiveCallSummary[] = [];
	for (const row of rows) {
		const at = last.get(row.id) ?? row.startedAt;
		const held = await heldNow(deps, row);
		if (!isLive(row, at, now, held)) continue;
		const { intent_lines: _, ...summary } = await summaryOf(
			deps,
			row,
			at,
			held,
		);
		out.push(summary);
	}
	return out;
}

/** One call as it stands, its words after `after` (a seq); undefined: no such call. */
export async function liveCallView(
	deps: ServiceDeps,
	call_id: string,
	after = 0,
): Promise<LiveCallView | undefined> {
	if (!isUuid(call_id)) return undefined;
	const [row] = await callRows(deps, and(eq(calls.id, call_id)));
	if (row === undefined) return undefined;
	const now = deps.clock.now().getTime();
	const at = (await lastActivity(deps, [row.id])).get(row.id) ?? row.startedAt;
	const { views, held, holding, wrapUp } = await requestsOf(
		deps,
		row.id,
		(heldNow) => !isLive(row, at, now, heldNow),
	);
	const live = isLive(row, at, now, held);
	const summary = await summaryOf(deps, row, at, held);
	const turnRows = await deps.db
		.select({
			seq: callTurns.seq,
			role: callTurns.role,
			kind: callTurns.kind,
			text: callTurns.text,
			at: callTurns.createdAt,
		})
		.from(callTurns)
		.where(and(eq(callTurns.callId, row.id), gt(callTurns.seq, after)))
		.orderBy(asc(callTurns.seq))
		.limit(MAX_TURNS);
	const turns: LiveTurn[] = turnRows.flatMap((t) =>
		(t.role === "caller" || t.role === "assistant") &&
		(t.kind === "speech" || t.kind === "dtmf") &&
		t.text.trim() !== ""
			? [
					{
						seq: t.seq,
						role: t.role,
						text: redactCardNumbers(t.text).text,
						at: t.at,
					},
				]
			: [],
	);
	const last_seq = turnRows.reduce((m, t) => Math.max(m, t.seq), after);
	const chat = summary.channel === "web_chat";
	return {
		...summary,
		taken_over: held,
		live,
		ended_at: row.endedAt,
		turns,
		last_seq,
		requests: views,
		can: {
			callback: live && !wrapUp && row.fromE164 !== null,
			say: live && !wrapUp,
			take_over: live && !wrapUp && chat && !holding,
			hand_back: live && !wrapUp && chat && holding,
		},
	};
}

/** Why the owner's line is refused here, or undefined. The brain checks it again with its ledger. */
export const liveLineProblem = (text: string): string | undefined =>
	ownerLineProblem(text, new FactLedger());

async function liveRow(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<CallRow, LiveRefusal>> {
	if (!isUuid(call_id)) return err({ code: "not_found" });
	const [row] = await callRows(deps, and(eq(calls.id, call_id)));
	if (row === undefined) return err({ code: "not_found" });
	const at = (await lastActivity(deps, [row.id])).get(row.id) ?? row.startedAt;
	const held = await heldNow(deps, row);
	if (!isLive(row, at, deps.clock.now().getTime(), held))
		return err({ code: "not_live" });
	return ok(row);
}

async function insertRequest(
	deps: ServiceDeps,
	row: CallRow,
	kind: LiveRequestKind,
	via: LiveRequestVia,
	text: string | null,
): Promise<Result<{ request_id: string }, LiveRefusal>> {
	const id = deps.ids.uuid();
	const now = deps.clock.now();
	try {
		await deps.db.insert(liveCallRequests).values({
			id,
			callId: row.id,
			kind,
			text,
			requestedVia: via,
			createdAt: now,
		});
	} catch (error) {
		if (sqlState(error) === SQLSTATE_UNIQUE_VIOLATION)
			return err({ code: "already_asked" });
		throw error;
	}
	// Ids and the kind only: the owner's words stay in their row (they are purged with the call).
	await recordAudit(deps.db, {
		actor_type: "owner",
		actor_id: via,
		action: `live_call_${kind}_asked`,
		entity_type: "live_call_request",
		entity_id: id,
		call_id: row.id,
		at: now,
	});
	return ok({ request_id: id });
}

/** "I'll call them back now": a callback task for the owner, and the receptionist wraps up. */
export async function askCallback(
	deps: ServiceDeps,
	call_id: string,
	via: LiveRequestVia,
): Promise<Result<{ request_id: string; task_id: string }, LiveRefusal>> {
	const found = await liveRow(deps, call_id);
	if (!found.ok) return found;
	const row = found.value;
	if (row.fromE164 === null) return err({ code: "no_number" });
	const asked = await insertRequest(deps, row, "wrap_up", via, null);
	if (!asked.ok) return asked;
	const task = await upsertTaskForCall(deps, row.id, {
		kind: "callback",
		title: "You said you'd call them back now",
		body: `You took this ${channelOf(row.provider) === "call" ? "call" : "chat"} over from the receptionist; it wraps up and tells them you will call.`,
		priority: 2,
		match: "kind_and_title",
		actor: "owner",
	});
	return ok({ request_id: asked.value.request_id, task_id: task.task_id });
}

/** A line for the receptionist to say (voice) or post (chat), checked before it is queued. */
export async function askSay(
	deps: ServiceDeps,
	call_id: string,
	text: string,
	via: LiveRequestVia,
): Promise<Result<{ request_id: string }, LiveRefusal>> {
	const problem = liveLineProblem(text);
	if (problem !== undefined) return err({ code: "bad_words", reason: problem });
	const found = await liveRow(deps, call_id);
	if (!found.ok) return found;
	const { wrapUp } = await requestsOf(deps, call_id, () => false);
	if (wrapUp) return err({ code: "not_live" });
	return insertRequest(deps, found.value, "say", via, text.trim());
}

/** Web chat only: the owner answers from now on (take_over) or hands it back (hand_back). */
export async function askHold(
	deps: ServiceDeps,
	call_id: string,
	kind: "take_over" | "hand_back",
	via: LiveRequestVia,
): Promise<Result<{ request_id: string }, LiveRefusal>> {
	const found = await liveRow(deps, call_id);
	if (!found.ok) return found;
	if (channelOf(found.value.provider) !== "web_chat")
		return err({ code: "not_chat" });
	const { holding, wrapUp } = await requestsOf(deps, call_id, () => false);
	if (wrapUp) return err({ code: "not_live" });
	if (kind === "take_over" && holding) return err({ code: "already_asked" });
	if (kind === "hand_back" && !holding) return err({ code: "not_held" });
	return insertRequest(deps, found.value, kind, via, null);
}

/** Plain words for a refusal or an outcome code, for the owner. */
export const LIVE_WORDS: Readonly<Record<string, string>> = {
	not_found: "There is no such call.",
	not_live: "That call or chat has ended, or is already wrapping up.",
	not_chat:
		"Only a web chat can be taken over; on a call, send a line or say you'll call back.",
	no_number: "There is no number to call back on. Send a line instead.",
	already_asked: "That was already asked.",
	not_held: "You are not holding this chat.",
	empty: "Write something to send.",
	too_long: `A line can be at most ${LIVE_LINE_MAX_CHARS} characters.`,
	bad_characters: "The line has characters that can't be said.",
	holds_card: "A card number is never sent.",
	unconfirmed_figure:
		"The receptionist never says a price or figure the call hasn't confirmed. Send the figure in a quote instead.",
	unknown_kind: "The receptionist didn't know what to do with it.",
};
