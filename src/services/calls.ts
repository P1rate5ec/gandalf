import { and, asc, desc, eq, isNull, lt, max, sql } from "drizzle-orm";
import {
	auditEvents,
	calls,
	callTurns,
	consentRecords,
	pendingActions,
	toolInvocations,
} from "../db/schema.js";
import { redactCardNumbers } from "../domain/safety/index.js";
import type {
	ActorType,
	CallEndReason,
	RecordingConsent,
	TurnKind,
	TurnRole,
} from "../domain/shared/enums.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { normalizeCallerId } from "./caller_id.js";
import {
	inTransaction,
	isUuid,
	lockCall,
	type ServiceDeps,
	ServiceError,
	SQLSTATE_UNIQUE_VIOLATION,
	sqlState,
	type Tx,
} from "./deps.js";

export type CallRow = typeof calls.$inferSelect;
export type TurnRow = typeof callTurns.$inferSelect;

export const MAX_TURN_TEXT = 8000;

export interface StartCallInput {
	provider: string;
	provider_call_id: string;
	from_e164: string | null;
	to_e164: string | null;
	is_simulated: boolean;
	actor?: ActorType;
}

/** Idempotent on (provider, provider_call_id): a repeat returns the existing call (R-17). */
export async function startCall(
	deps: ServiceDeps,
	input: StartCallInput,
): Promise<{ call: CallRow; created: boolean }> {
	const now = deps.clock.now();
	// H-1: a caller ID that is not valid E.164 is no identity at all: store none.
	const fromId = normalizeCallerId(input.from_e164);
	const from = fromId.e164;
	const to = normalizeCallerId(input.to_e164).e164;
	const inserted = await deps.db
		.insert(calls)
		.values({
			id: deps.ids.uuid(),
			direction: "inbound",
			provider: input.provider,
			providerCallId: input.provider_call_id,
			fromE164: from,
			toE164: to,
			startedAt: now,
			isSimulated: input.is_simulated,
			createdAt: now,
		})
		.onConflictDoNothing({ target: [calls.provider, calls.providerCallId] })
		.returning();
	const created = inserted[0];
	if (created !== undefined) {
		await recordAudit(deps.db, {
			actor_type: input.actor ?? "system",
			action: "call_started",
			entity_type: "call",
			entity_id: created.id,
			call_id: created.id,
			data: {
				caller_id_present: from !== null,
				is_simulated: input.is_simulated,
				// H-1: the length of a discarded raw caller ID, never the value.
				...(fromId.discarded
					? { caller_id_discarded_length: fromId.raw_length }
					: {}),
			},
			at: now,
		});
		return { call: created, created: true };
	}
	const [existing] = await deps.db
		.select()
		.from(calls)
		.where(
			and(
				eq(calls.provider, input.provider),
				eq(calls.providerCallId, input.provider_call_id),
			),
		);
	if (existing === undefined) {
		throw new ServiceError("startCall", "conflicting call row disappeared");
	}
	// Task 13c (R13B-6): simulated and real never share a row, in either direction.
	if (existing.isSimulated !== input.is_simulated)
		throw new ServiceError(
			"startCall",
			existing.isSimulated
				? "a real call met a simulated call row"
				: "a simulated call met a real call row",
		);
	return { call: existing, created: false };
}

export interface AppendTurnInput {
	role: TurnRole;
	kind: TurnKind;
	text: string;
	stt_confidence?: number;
	was_interrupted?: boolean;
	metrics?: Record<string, unknown>;
	/** Round 4 (FR-1): the turn's own id, given when the session created the turn. */
	id?: string;
}

/** Round 4: the id given to appendTurn is a row of another call or of the other role. */
export class TurnIdTaken extends ServiceError {
	constructor() {
		super("appendTurn", "the turn id names another turn");
		this.name = "TurnIdTaken";
	}
}

/** The row with `id` when it is this call's turn of `role`; throws when it is another turn. */
async function rowWithId(
	tx: Tx,
	call_id: string,
	role: TurnRole,
	id: string,
): Promise<TurnRow | undefined> {
	const [row] = await tx.select().from(callTurns).where(eq(callTurns.id, id));
	if (row === undefined) return undefined;
	if (row.callId !== call_id || row.role !== role) throw new TurnIdTaken();
	return row;
}

/**
 * Stores one transcript turn with the next sequence number of the call. Card
 * numbers are redacted here as defence in depth; the original is never stored.
 * Round 4 (FR-1): with `id`, the row gets that id, and a turn already stored with it (a write
 * whose reply was lost, or a replay that got there first) is returned as it is: the id decides,
 * so a write and a replay of one turn never store it twice.
 */
export async function appendTurn(
	deps: ServiceDeps,
	call_id: string,
	input: AppendTurnInput,
): Promise<TurnRow> {
	const redacted = redactCardNumbers(input.text.slice(0, MAX_TURN_TEXT));
	const now = deps.clock.now();
	const id = input.id?.toLowerCase();
	if (id !== undefined && !isUuid(id))
		throw new ServiceError("appendTurn", "turn id is not a uuid");
	for (let attempt = 0; ; attempt++) {
		try {
			return await inTransaction(deps, async (tx) => {
				await lockCall(tx, call_id);
				if (id !== undefined) {
					const stored = await rowWithId(tx, call_id, input.role, id);
					if (stored !== undefined) return stored;
				}
				const [last] = await tx
					.select({ seq: max(callTurns.seq) })
					.from(callTurns)
					.where(eq(callTurns.callId, call_id));
				const seq = (last?.seq ?? 0) + 1;
				const [row] = await tx
					.insert(callTurns)
					.values({
						id: id ?? deps.ids.uuid(),
						callId: call_id,
						seq,
						role: input.role,
						kind: input.kind,
						text: redacted.text,
						wasInterrupted: input.was_interrupted ?? false,
						sttConfidence: input.stt_confidence ?? null,
						metrics: input.metrics ?? null,
						createdAt: now,
					})
					.onConflictDoNothing({ target: callTurns.id })
					.returning();
				if (row === undefined) {
					// Another transaction stored the id between the read and the insert.
					const stored =
						id === undefined
							? undefined
							: await rowWithId(tx, call_id, input.role, id);
					if (stored !== undefined) return stored;
					throw new ServiceError("appendTurn", "insert returned no row");
				}
				if (redacted.redactions > 0) {
					await recordAudit(tx, {
						actor_type: "system",
						action: "card_redacted",
						entity_type: "call_turn",
						entity_id: row.id,
						call_id,
						data: { count: redacted.redactions, role: input.role, seq },
						at: now,
					});
				}
				return row;
			});
		} catch (error) {
			// The row lock makes this rare; a unique clash is retried a bounded number of times.
			if (sqlState(error) !== SQLSTATE_UNIQUE_VIOLATION || attempt >= 2)
				throw error;
		}
	}
}

/** Replaces an assistant turn's text with what the caller actually heard (R-14). */
export async function markTurnSpoken(
	deps: ServiceDeps,
	turn_id: string,
	spoken: { text: string; was_interrupted: boolean },
): Promise<void> {
	const redacted = redactCardNumbers(spoken.text.slice(0, MAX_TURN_TEXT));
	const updated = await deps.db
		.update(callTurns)
		.set({
			text: redacted.text,
			wasInterrupted: spoken.was_interrupted,
			// BR-5: the transport said what was heard. BR-3: words heard by the caller are speech.
			metrics: sql`coalesce(${callTurns.metrics}, '{}'::jsonb) || '{"heard":"reported"}'::jsonb`,
			...(redacted.text === "" ? {} : { kind: "speech" as const }),
		})
		.where(eq(callTurns.id, turn_id))
		.returning({ id: callTurns.id });
	if (updated.length === 0)
		throw new ServiceError("markTurnSpoken", "turn not found");
}

/**
 * R-15 extended: a card number split across two caller turns is redacted
 * retroactively in the earlier, already stored caller turn. Only caller turns of
 * the given call can be rewritten; the new text is redacted again.
 */
export async function rewriteCallerTurn(
	deps: ServiceDeps,
	call_id: string,
	turn_id: string,
	text: string,
): Promise<void> {
	const redacted = redactCardNumbers(text.slice(0, MAX_TURN_TEXT));
	const updated = await deps.db
		.update(callTurns)
		.set({ text: redacted.text })
		.where(
			and(
				eq(callTurns.id, turn_id),
				eq(callTurns.callId, call_id),
				eq(callTurns.role, "caller"),
			),
		)
		.returning({ id: callTurns.id });
	if (updated.length === 0)
		throw new ServiceError("rewriteCallerTurn", "caller turn not found");
}

/** Sequence number of the latest caller turn, 0 when the caller has not spoken. */
export async function latestCallerSeq(
	deps: ServiceDeps,
	call_id: string,
): Promise<number> {
	const [row] = await deps.db
		.select({ seq: max(callTurns.seq) })
		.from(callTurns)
		.where(and(eq(callTurns.callId, call_id), eq(callTurns.role, "caller")));
	return row?.seq ?? 0;
}

/** Writes the ai_disclosure consent record and the disclosure time, once per call. */
export async function recordDisclosure(
	deps: ServiceDeps,
	call_id: string,
	wording_version: string,
): Promise<void> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		await lockCall(tx, call_id);
		const updated = await tx
			.update(calls)
			.set({ aiDisclosedAt: now })
			.where(and(eq(calls.id, call_id), isNull(calls.aiDisclosedAt)))
			.returning({ id: calls.id });
		if (updated.length === 0) return;
		await tx.insert(consentRecords).values({
			id: deps.ids.uuid(),
			callId: call_id,
			kind: "ai_disclosure",
			status: "disclosed",
			wordingVersion: wording_version,
			createdAt: now,
		});
		await recordAudit(tx, {
			actor_type: "system",
			action: "ai_disclosed",
			entity_type: "call",
			entity_id: call_id,
			call_id,
			data: { wording_version },
			at: now,
		});
	});
}

export async function setRecordingConsent(
	deps: ServiceDeps,
	call_id: string,
	consent: RecordingConsent,
	wording_version: string,
): Promise<void> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		await lockCall(tx, call_id);
		await tx
			.update(calls)
			.set({ recordingConsent: consent })
			.where(eq(calls.id, call_id));
		if (consent === "granted" || consent === "declined") {
			await tx.insert(consentRecords).values({
				id: deps.ids.uuid(),
				callId: call_id,
				kind: "recording",
				status: consent === "granted" ? "given" : "declined",
				wordingVersion: wording_version,
				createdAt: now,
			});
		}
		await recordAudit(tx, {
			actor_type: "system",
			action: "recording_consent_set",
			entity_type: "call",
			entity_id: call_id,
			call_id,
			data: { consent, wording_version },
			at: now,
		});
	});
}

/** Idempotent: the first end wins. */
export async function endCall(
	deps: ServiceDeps,
	call_id: string,
	reason: CallEndReason,
	summary?: string,
): Promise<void> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		const updated = await tx
			.update(calls)
			.set({
				endedAt: now,
				endReason: reason,
				...(summary !== undefined ? { summary } : {}),
			})
			.where(and(eq(calls.id, call_id), isNull(calls.endedAt)))
			.returning({ id: calls.id });
		if (updated.length === 0) return;
		await recordAudit(tx, {
			actor_type: "system",
			action: "call_ended",
			entity_type: "call",
			entity_id: call_id,
			call_id,
			data: { reason },
			at: now,
		});
	});
}

export async function markCallUrgent(
	deps: ServiceDeps,
	call_id: string,
): Promise<void> {
	await deps.db
		.update(calls)
		.set({ urgent: true })
		.where(eq(calls.id, call_id));
}

export async function getCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<CallRow | undefined> {
	if (!isUuid(call_id)) return undefined;
	const [row] = await deps.db.select().from(calls).where(eq(calls.id, call_id));
	return row;
}

export interface CallDetail {
	call: CallRow;
	turns: TurnRow[];
	consents: (typeof consentRecords.$inferSelect)[];
	tool_invocations: (typeof toolInvocations.$inferSelect)[];
	pending_actions: (typeof pendingActions.$inferSelect)[];
	audit_events: (typeof auditEvents.$inferSelect)[];
}

/** Everything the inspection UI shows about one call. */
export async function getCallDetail(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<CallDetail, { code: "not_found" }>> {
	const call = await getCall(deps, call_id);
	if (call === undefined) return err({ code: "not_found" });
	const [turns, consents, invocations, actions, audit] = await Promise.all([
		deps.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.callId, call_id))
			.orderBy(asc(callTurns.seq)),
		deps.db
			.select()
			.from(consentRecords)
			.where(eq(consentRecords.callId, call_id))
			.orderBy(asc(consentRecords.createdAt)),
		deps.db
			.select()
			.from(toolInvocations)
			.where(eq(toolInvocations.callId, call_id))
			.orderBy(asc(toolInvocations.createdAt)),
		deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, call_id))
			.orderBy(asc(pendingActions.createdAt)),
		deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, call_id))
			.orderBy(asc(auditEvents.id)),
	]);
	return ok({
		call,
		turns,
		consents,
		tool_invocations: invocations,
		pending_actions: actions,
		audit_events: audit,
	});
}

const MAX_PAGE = 200;

/** Newest first; `before` pages on started_at. */
export async function listCalls(
	deps: ServiceDeps,
	options: { limit: number; before?: Date },
): Promise<CallRow[]> {
	const limit = Math.min(Math.max(1, Math.floor(options.limit)), MAX_PAGE);
	return deps.db
		.select()
		.from(calls)
		.where(
			options.before === undefined
				? sql`true`
				: lt(calls.startedAt, options.before),
		)
		.orderBy(desc(calls.startedAt), desc(calls.id))
		.limit(limit);
}
