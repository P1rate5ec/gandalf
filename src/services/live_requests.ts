import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import {
	calls,
	callTurns,
	LIVE_REQUEST_KINDS,
	type LiveRequestKind,
	type LiveRequestOutcome,
	liveCallRequestOutcomes,
	liveCallRequests,
} from "../db/schema.js";
import { WEB_CHAT_PROVIDER } from "../domain/shared/web_forms.js";
import type { ServiceDeps } from "./deps.js";

/*
 * The brain's side of the owner's word into a live call (D-165). It reads the requests the
 * owner's side wrote for one call, oldest first, that have no outcome yet, and records what became
 * of each. It writes only outcomes: the public role cannot make a request (src/db/runtime_role.ts).
 * Shared by the public brain and nothing of the owner's: it imports no owner code (invariant 1).
 */

/** At most this many requests are taken at one turn; the rest wait for the next. */
export const MAX_REQUESTS_PER_TURN = 5;

export interface PendingLiveRequest {
	readonly id: string;
	readonly kind: LiveRequestKind;
	/** The owner's line for `say`, as stored; checked again before it is said. */
	readonly text: string | null;
}

/**
 * D-175: an open web chat the owner holds, as the database has it: the call row is not ended and
 * the last take-over or hand-back the brain carried out (outcome `said`) is a take-over. This is
 * the durable record of who holds a chat; a session's own flag is rebuilt from it after a restart.
 */
export interface HeldChat {
	readonly call_id: string;
	readonly provider: string;
	readonly provider_call_id: string;
	readonly from_e164: string | null;
	readonly started_at: Date;
	readonly ai_disclosed: boolean;
	/** The call's last stored turn, or its start: what "nothing from either side" is counted from. */
	readonly last_activity: Date;
}

/** At most this many held chats are read at once (text takes at most half of the call slots). */
export const MAX_HELD_CHATS = 50;

/** What the session reads and writes, so a test can stand in for the database. */
export interface LiveRequestsPort {
	/** D-175: the call as a held chat, or undefined when it is ended, not a chat or not held. */
	held?(call_id: string): Promise<HeldChat | undefined>;
	pending(call_id: string): Promise<PendingLiveRequest[]>;
	settle(
		request_id: string,
		call_id: string,
		outcome: LiveRequestOutcome,
		reason?: string,
	): Promise<void>;
}

const isKind = (value: string): value is LiveRequestKind =>
	(LIVE_REQUEST_KINDS as readonly string[]).includes(value);

const REASON = /^[a-z_]{1,40}$/;

/** D-175: the open web chats the owner holds now (all of them, or the one call), newest first. */
export async function heldWebChats(
	deps: ServiceDeps,
	only: { call_id?: string } = {},
): Promise<HeldChat[]> {
	const open = await deps.db
		.select({
			call_id: calls.id,
			provider: calls.provider,
			provider_call_id: calls.providerCallId,
			from_e164: calls.fromE164,
			started_at: calls.startedAt,
			disclosed_at: calls.aiDisclosedAt,
		})
		.from(calls)
		.where(
			and(
				eq(calls.provider, WEB_CHAT_PROVIDER),
				isNull(calls.endedAt),
				eq(calls.isSimulated, false),
				// Only a call with a take-over the brain carried out can be held.
				sql`exists (select 1 from ${liveCallRequests}
					inner join ${liveCallRequestOutcomes}
						on ${liveCallRequestOutcomes.requestId} = ${liveCallRequests.id}
					where ${liveCallRequests.callId} = ${calls.id}
						and ${liveCallRequests.kind} = 'take_over'
						and ${liveCallRequestOutcomes.outcome} = 'said')`,
				...(only.call_id === undefined ? [] : [eq(calls.id, only.call_id)]),
			),
		)
		.orderBy(desc(calls.startedAt), asc(calls.id))
		.limit(MAX_HELD_CHATS);
	if (open.length === 0) return [];
	const ids = open.map((row) => row.call_id);
	// The one carried out last is the state now. Two carried out in the same millisecond have
	// no order of their own (FL-345); the owner's view reads them by request time.
	const said = await deps.db
		.select({ call_id: liveCallRequests.callId, kind: liveCallRequests.kind })
		.from(liveCallRequests)
		.innerJoin(
			liveCallRequestOutcomes,
			eq(liveCallRequestOutcomes.requestId, liveCallRequests.id),
		)
		.where(
			and(
				inArray(liveCallRequests.callId, ids),
				inArray(liveCallRequests.kind, ["take_over", "hand_back"]),
				eq(liveCallRequestOutcomes.outcome, "said"),
			),
		)
		.orderBy(
			asc(liveCallRequestOutcomes.at),
			asc(liveCallRequests.createdAt),
			asc(liveCallRequests.id),
		);
	const state = new Map<string, boolean>();
	for (const row of said) state.set(row.call_id, row.kind === "take_over");
	const turns = await deps.db
		.select({ call_id: callTurns.callId, at: max(callTurns.createdAt) })
		.from(callTurns)
		.where(inArray(callTurns.callId, ids))
		.groupBy(callTurns.callId);
	const last = new Map(turns.map((row) => [row.call_id, row.at]));
	return open
		.filter((row) => state.get(row.call_id) === true)
		.map(({ disclosed_at, ...row }) => ({
			...row,
			ai_disclosed: disclosed_at !== null,
			last_activity: last.get(row.call_id) ?? row.started_at,
		}));
}

export function liveRequestsOf(deps: ServiceDeps): LiveRequestsPort {
	return {
		async held(call_id) {
			const [chat] = await heldWebChats(deps, { call_id });
			return chat;
		},
		async pending(call_id) {
			const rows = await deps.db
				.select({
					id: liveCallRequests.id,
					kind: liveCallRequests.kind,
					text: liveCallRequests.text,
				})
				.from(liveCallRequests)
				.leftJoin(
					liveCallRequestOutcomes,
					eq(liveCallRequestOutcomes.requestId, liveCallRequests.id),
				)
				.where(
					and(
						eq(liveCallRequests.callId, call_id),
						isNull(liveCallRequestOutcomes.requestId),
					),
				)
				.orderBy(asc(liveCallRequests.createdAt), asc(liveCallRequests.id))
				.limit(MAX_REQUESTS_PER_TURN);
			// A kind this code does not know is never acted on (fail closed); it is refused.
			return rows.map((row) => ({
				id: row.id,
				kind: isKind(row.kind) ? row.kind : ("unknown" as LiveRequestKind),
				text: row.text,
			}));
		},
		async settle(request_id, call_id, outcome, reason) {
			await deps.db
				.insert(liveCallRequestOutcomes)
				.values({
					requestId: request_id,
					callId: call_id,
					outcome,
					reason: reason !== undefined && REASON.test(reason) ? reason : null,
					at: deps.clock.now(),
				})
				.onConflictDoNothing({ target: liveCallRequestOutcomes.requestId });
		},
	};
}

/** Every request of a call that never got an outcome is closed as `ended_first` (the call ended). */
export async function closeLiveRequests(
	deps: ServiceDeps,
	call_id: string,
): Promise<number> {
	const port = liveRequestsOf(deps);
	let closed = 0;
	for (;;) {
		const open = await port.pending(call_id);
		if (open.length === 0) return closed;
		for (const request of open) {
			await port.settle(request.id, call_id, "ended_first");
			closed++;
		}
	}
}
