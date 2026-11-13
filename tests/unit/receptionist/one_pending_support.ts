// Helpers for the wave 2 task 9 session proofs (one_pending*.test.ts): a call whose first turn
// proposes the caller's details, the stored rows a report changes, and a database trigger that
// makes any change to a pending action's read_back_spoken_at fail (to prove that a report's
// writes are one transaction, coordinator's addition E).
import { asc, eq, sql } from "drizzle-orm";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { callTurns, leads, pendingActions } from "../../../src/db/schema.js";
import { FactLedger } from "../../../src/domain/safety/index.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import type { ToolResult } from "../../../src/tools/registry.js";
import {
	auditOf,
	CALLER,
	collect,
	type Harness,
	openSession,
	said,
	tools,
	turnIdOf,
} from "./support.js";

export const CA = { locale: { default_country: "CA" } };
export const DETAILS = { full_name: "Ana Lima", phone: "416 555 0101" };
/** The stored (unwrapped) read-back of DETAILS: the content the caller must hear. */
export const NAME_SENTENCE = "I have your name as Ana Lima.";
export const WRAPPER = "Is that right?";

export const saveDetails = (id = "s1", speak?: string): ScriptedStep =>
	tools({
		id,
		name: "save_caller_details",
		args: DETAILS,
		...(speak !== undefined ? { speak } : {}),
	});

/** The model says, as its own words, what the newest tool message says was spoken. */
export const repeatReadBack: ScriptedStep = {
	respond: (request) => {
		let text = "";
		for (const m of request.messages) {
			if (m.role !== "tool") continue;
			const parsed = JSON.parse(m.content) as {
				spoken_to_caller_by_system?: unknown;
			};
			if (typeof parsed.spoken_to_caller_by_system === "string")
				text = parsed.spoken_to_caller_by_system;
		}
		return say(text);
	},
};

export interface ProposingCall {
	h: Harness;
	/** The proposing turn's events (greeting excluded). */
	events: OutputEvent[];
	turnId: string;
	/** Everything the server emitted in the turn, as the transport received it. */
	emitted: string;
	/** The proposed action's id and stored read-back (the content). */
	actionId: string;
	content: string;
}

/**
 * Opens a session whose first caller turn runs `steps[0]` (a proposal); later steps serve
 * later turns. Nothing is reported played.
 */
export async function proposingCall(
	steps: ScriptedStep[],
	options: Parameters<typeof openSession>[0] = {},
	beforeInput?: (h: Harness) => Promise<void>,
): Promise<ProposingCall> {
	const h = await openSession({ config: CA, ...options, steps });
	await collect(h.session.greet());
	await beforeInput?.(h);
	const events = await collect(
		h.session.handleInput({
			kind: "speech",
			text: "I'm Ana Lima, 416 555 0101.",
		}),
	);
	const [row] = await h.db.select().from(pendingActions);
	if (row === undefined) throw new Error("precondition: no proposal stored");
	return {
		h,
		events,
		turnId: turnIdOf(events),
		emitted: said(events).join(" "),
		actionId: row.id,
		content: row.readBack,
	};
}

export async function actionRow(h: Harness, id: string) {
	const [row] = await h.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.id, id));
	if (row === undefined) throw new Error(`no pending action ${id}`);
	return row;
}

export async function proposedRows(h: Harness) {
	return (await h.db.select().from(pendingActions)).filter(
		(r) => r.status === "proposed",
	);
}

export async function leadCount(h: Harness): Promise<number> {
	return (await h.db.select().from(leads)).length;
}

/** Audit rows with this action, in order (data included). */
export async function audits(h: Harness, action: string) {
	return (await auditOf(h.db)).filter((a) => a.action === action);
}

/** The stored assistant turns of the call, oldest first. */
export async function assistantRows(h: Harness) {
	return (
		await h.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.callId, h.session.callId))
			.orderBy(asc(callTurns.seq))
	).filter((t) => t.role === "assistant");
}

/** Text and interruption flag of the newest stored assistant turn. */
export async function lastAssistant(h: Harness) {
	const last = (await assistantRows(h)).at(-1);
	return { text: last?.text, was_interrupted: last?.wasInterrupted };
}

export function report(
	h: Harness,
	turnId: string,
	text: string,
	was_interrupted: boolean,
) {
	return h.session.noteSpoken(turnId, { text, was_interrupted });
}

/** Any change to a pending action's read_back_spoken_at raises (SQLSTATE P0001, not an outage). */
export async function blockHearingWrites(h: Harness): Promise<void> {
	await h.db.execute(
		sql.raw(`CREATE OR REPLACE FUNCTION t9_block_hearing() RETURNS trigger AS $$
BEGIN
  IF OLD.read_back_spoken_at IS DISTINCT FROM NEW.read_back_spoken_at THEN
    RAISE EXCEPTION 't9: injected hearing write failure';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`),
	);
	await h.db.execute(
		sql.raw(
			"CREATE TRIGGER t9_block_hearing BEFORE UPDATE ON pending_actions FOR EACH ROW EXECUTE FUNCTION t9_block_hearing()",
		),
	);
}

export async function unblockHearingWrites(h: Harness): Promise<void> {
	await h.db.execute(
		sql.raw("DROP TRIGGER t9_block_hearing ON pending_actions"),
	);
}

/** A public registry the test keeps a handle on, to confirm through confirmAndCommit (task 6). */
export function keptRegistry() {
	const registry = createPublicToolRegistry();
	const confirm = (h: Harness, action_id: string): Promise<ToolResult> =>
		registry.confirmAndCommit(
			{
				deps: h.services,
				call: {
					call_id: h.session.callId,
					from_e164: CALLER,
					latest_caller_seq: 0,
					last_input_kind: "speech",
				},
				ledger: new FactLedger(),
			},
			{ action_id, source: "model" },
		);
	return { registry, confirm };
}
