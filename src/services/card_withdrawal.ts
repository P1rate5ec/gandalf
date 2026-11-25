import { and, eq, ne } from "drizzle-orm";
import { pendingActions, toolInvocations } from "../db/schema.js";
import { stablePayloadHash } from "../domain/confirmation/index.js";
import {
	isMadeOfCard,
	maskCardDigits,
	maskCardDigitsDeep,
	maskDigitRuns,
} from "../domain/safety/index.js";
import { closeAction } from "./action_close.js";
import { rewriteCallerTurn } from "./calls.js";
import {
	inTransaction,
	isUuid,
	lockCall,
	type ServiceDeps,
	type Tx,
} from "./deps.js";
import { withdrawCallPhone } from "./phone_withdrawal.js";
import { DETAILS } from "./settle_details.js";
import { maskStoredTurnDigits } from "./turn_redaction.js";

/*
 * The storage half of a card's withdrawal (src/receptionist/card_withdrawal.ts, and the spool
 * import). Only rows that may change are touched: `audit_events` and `negotiation_events` are
 * append-only and hold no caller digits. Always before the call's actions are settled
 * (action_settle.ts), so that no settle stores a value that was the card's.
 */

export interface CardWithdrawal {
	/** The digits of the cards completed, as the caller gave them. Never stored or logged. */
	readonly cards: readonly string[];
	/** The caller's turns and the text each now has. */
	readonly caller_rows: readonly { id: string; text: string }[];
	/** Assistant turns whose digit runs are masked. */
	readonly masked_rows: readonly string[];
}

const PHONE_FIELDS: readonly string[] = ["phone_e164", "phone_raw"];

type Payload = Record<string, unknown>;

/** The payload without the card: a detail that held it is dropped, other text loses the digits. */
function withoutCard(
	tool: string,
	payload: Payload,
	cards: readonly string[],
	line: string | null,
): { payload: Payload; changed: boolean } {
	let changed = false;
	const out: Payload = {};
	for (const [key, value] of Object.entries(payload)) {
		// The line's own number is never the card's (withdrawCallPhone's rule).
		const isPhone = PHONE_FIELDS.includes(key) && typeof value === "string";
		if (isPhone && value === line) {
			out[key] = value;
			continue;
		}
		const masked =
			isPhone && isMadeOfCard(value, cards)
				? { value, changed: true }
				: maskCardDigitsDeep(value, cards);
		changed ||= masked.changed;
		if (!masked.changed || tool !== DETAILS) out[key] = masked.value;
	}
	return { payload: changed ? out : payload, changed };
}

function withoutPhone(
	payload: Payload,
	line: string | null,
): { payload: Payload; changed: boolean } {
	const kept = Object.entries(payload).filter(
		([key, value]) => !PHONE_FIELDS.includes(key) || value === line,
	);
	return { payload: Object.fromEntries(kept), changed: true };
}

/**
 * The call's actions that hold a piece of the card, or just those in `only` when given: an open one
 * is closed (`expired`, by the system; it can be neither confirmed nor said again), and the
 * payload and read-back of each lose the digits, so that a later settle stores none of them. A
 * confirmed action stands. Returns the tools of the actions closed.
 */
async function withdrawActions(
	tx: Tx,
	deps: ServiceDeps,
	call: { id: string; from_e164: string | null },
	cards: readonly string[],
	only: ReadonlySet<string> | undefined,
): Promise<string[]> {
	const rows = await tx
		.select()
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call.id),
				ne(pendingActions.status, "confirmed"),
			),
		);
	const closed: string[] = [];
	for (const row of rows) {
		const named = only?.has(row.id) === true;
		if (only !== undefined && !named) continue;
		const found = withoutCard(
			row.toolName,
			row.payload as Payload,
			cards,
			call.from_e164,
		);
		// Named, and its digits are not to be seen here: the phone it holds is what was withdrawn.
		const kept =
			named && !found.changed
				? withoutPhone(row.payload as Payload, call.from_e164)
				: found;
		const spoken = named
			? maskDigitRuns(row.readBack).text
			: maskCardDigits(row.readBack, cards);
		if (!named && !kept.changed) continue;
		if (
			row.status === "proposed" &&
			(await closeAction(deps, {
				call_id: call.id,
				action_id: row.id,
				status: "expired",
				by: "system",
				audit: "action_card_withdrawn",
			}))
		)
			closed.push(row.toolName);
		await tx
			.update(pendingActions)
			.set({
				payload: kept.payload,
				payloadHash: stablePayloadHash(kept.payload),
				readBack: spoken,
			})
			.where(eq(pendingActions.id, row.id));
	}
	return closed;
}

/** The call's tool calls: arguments and results. */
async function withdrawInvocations(
	tx: Tx,
	call_id: string,
	cards: readonly string[],
): Promise<void> {
	const rows = await tx
		.select({
			id: toolInvocations.id,
			args: toolInvocations.args,
			result: toolInvocations.result,
		})
		.from(toolInvocations)
		.where(eq(toolInvocations.callId, call_id));
	for (const row of rows) {
		const args = maskCardDigitsDeep(row.args, cards);
		const result = maskCardDigitsDeep(row.result, cards);
		if (!args.changed && !result.changed) continue;
		await tx
			.update(toolInvocations)
			.set({ args: args.value, result: result.value })
			.where(eq(toolInvocations.id, row.id));
	}
}

/**
 * Actions and tool calls, and the saved phone. `named` (a spool import): the actions the session
 * knew to hold the card; then only those are actions of the card, and the phone is left to
 * `withdrawAfterReplay`, because `cards` are the digits the record's redaction removed, which may
 * hold more than the card.
 */
export async function withdrawCardFromRecords(
	deps: ServiceDeps,
	call_id: string,
	{ cards, named }: { cards: readonly string[]; named?: readonly string[] },
): Promise<string[]> {
	if (!isUuid(call_id) || (cards.length === 0 && named === undefined))
		return [];
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, call_id);
		const closed = await withdrawActions(
			tx,
			txDeps,
			{ id: call_id, from_e164: call.from_e164 },
			cards,
			named === undefined ? undefined : new Set(named),
		);
		await withdrawInvocations(tx, call_id, cards);
		if (named === undefined)
			await withdrawCallPhone(txDeps, call_id, [], cards);
		return closed;
	});
}

/** All of one withdrawal, or nothing of it. Returns the tools of the read-backs it closed. */
export async function withdrawCardFromStorage(
	deps: ServiceDeps,
	call_id: string,
	withdrawal: CardWithdrawal,
): Promise<string[]> {
	if (!isUuid(call_id)) return [];
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, call_id);
		const closed = await withdrawCardFromRecords(txDeps, call_id, {
			cards: withdrawal.cards,
		});
		for (const { id, text } of withdrawal.caller_rows) {
			// A turn that was never stored has nothing to rewrite.
			if (isUuid(id)) await rewriteCallerTurn(txDeps, call_id, id, text);
		}
		for (const row of withdrawal.masked_rows)
			await maskStoredTurnDigits(txDeps, call_id, row);
		return closed;
	});
}
