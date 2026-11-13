import { and, asc, eq } from "drizzle-orm";
import {
	appointments,
	auditEvents,
	contacts,
	pendingActions,
	tasks,
} from "../../../src/db/schema.js";
import { FactLedger } from "../../../src/domain/safety/index.js";
import { closeAction } from "../../../src/services/action_close.js";
import {
	appendTurn,
	latestCallerSeq,
	startCall,
} from "../../../src/services/calls.js";
import {
	latestHeard,
	noteReadBackSpoken,
} from "../../../src/services/pending_actions.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import type {
	CallContext,
	ToolContext,
	ToolRegistry,
	ToolResult,
} from "../../../src/tools/registry.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

/** What a keypad press did (task 12): committed, declined, or nothing. */
export type KeypadResult =
	| { kind: "committed"; result: ToolResult }
	| { kind: "declined"; closed: boolean }
	| { kind: "nothing" };

/** Drives the public registry the way a call session would, against a real database. */
export class CallHarness {
	private toolCalls = 0;
	/**
	 * The call's ledger, as a session keeps it: caller text and every tool result are
	 * added to it, and every tool sees it (K-02: read-back fragments are guarded with it).
	 */
	readonly ledger = new FactLedger();

	private constructor(
		readonly deps: TestDeps,
		readonly registry: ToolRegistry,
		readonly callId: string,
		readonly from: string | null,
	) {}

	static async open(
		options: {
			config?: unknown;
			from?: string | null;
			deps?: TestDeps;
			providerCallId?: string;
			/** A registry other than the public one (for test tools); defaults to the public registry. */
			registry?: ToolRegistry;
		} = {},
	): Promise<CallHarness> {
		const deps = options.deps ?? (await createTestDeps(options.config ?? {}));
		const from = options.from === undefined ? "+14165550101" : options.from;
		const { call } = await startCall(deps, {
			provider: "sim",
			provider_call_id: options.providerCallId ?? "call-1",
			from_e164: from,
			to_e164: null,
			is_simulated: true,
		});
		return new CallHarness(
			deps,
			options.registry ?? createPublicToolRegistry(),
			call.id,
			from,
		);
	}

	/** Another call on the same database. */
	async otherCall(
		providerCallId: string,
		from: string | null,
	): Promise<CallHarness> {
		return CallHarness.open({ deps: this.deps, providerCallId, from });
	}

	async callerSays(text: string, confidence?: number): Promise<void> {
		await appendTurn(this.deps, this.callId, {
			role: "caller",
			kind: "speech",
			text,
			...(confidence !== undefined ? { stt_confidence: confidence } : {}),
		});
		this.ledger.addFromCallerText(text);
	}

	async callerPresses(digits: string): Promise<void> {
		await appendTurn(this.deps, this.callId, {
			role: "caller",
			kind: "dtmf",
			text: digits,
		});
	}

	async ctx(): Promise<ToolContext> {
		const call: CallContext = {
			call_id: this.callId,
			from_e164: this.from,
			latest_caller_seq: await latestCallerSeq(this.deps, this.callId),
		};
		return { deps: this.deps, call, ledger: this.ledger };
	}

	/**
	 * Runs a tool the way a session would. A read-back in `speak` is spoken by the
	 * server and then reported as spoken by the transport (R-05 extended, T-04), as a
	 * real call does after the assistant turn is played; pass `speak: false` to model
	 * a turn whose read-back the caller never heard.
	 */
	async tool(
		name: string,
		args: unknown,
		toolCallId?: string,
		options: { speak?: boolean } = {},
	): Promise<ToolResult> {
		this.toolCalls++;
		const result = await this.registry.execute(
			await this.ctx(),
			name,
			args,
			toolCallId ?? `tc-${this.toolCalls}`,
		);
		this.ledger.addFromToolResult(result);
		if (
			options.speak !== false &&
			result.status === "needs_confirmation" &&
			result.speak !== undefined
		)
			await this.spoken(result.speak);
		return result;
	}

	/** The transport reports `text` as played to the caller (no stored assistant turn). */
	async spoken(text: string): Promise<string[]> {
		return noteReadBackSpoken(this.deps, {
			call_id: this.callId,
			turn_row_id: null,
			spoken_text: text,
		});
	}

	/**
	 * Task 12: the keypad decides only the heard read-back, as the session's keypad flow does
	 * (after the card and fallback paths): trailing `#` terminators are stripped; `1` commits
	 * through `confirmAndCommit` (source dtmf), `2` closes the action declined by dtmf, and other
	 * digits change nothing. The harness has no turns, so the awaited action is the call's latest
	 * heard one (`latestHeard`); with no heard read-back pending, a key changes nothing.
	 */
	async dtmf(digits: string): Promise<KeypadResult> {
		await this.callerPresses(digits);
		const decisive = digits.replace(/#+$/, "");
		const heard = await latestHeard(this.deps, this.callId);
		if (heard === undefined || (decisive !== "1" && decisive !== "2"))
			return { kind: "nothing" };
		if (decisive === "2") {
			const closed = await closeAction(this.deps, {
				call_id: this.callId,
				action_id: heard.id,
				status: "declined",
				by: "dtmf",
			});
			return { kind: "declined", closed };
		}
		const result = await this.registry.confirmAndCommit(await this.ctx(), {
			action_id: heard.id,
			source: "dtmf",
			dtmf_digits: "1",
		});
		this.ledger.addFromToolResult(result);
		return { kind: "committed", result };
	}

	/**
	 * Task 10: the commit a caller's agreement makes through the reply check (the model has
	 * no confirm tool). `action_id` is passed through as given (a missing one as "").
	 */
	async confirm(action_id: unknown): Promise<ToolResult> {
		const result = await this.registry.confirmAndCommit(await this.ctx(), {
			action_id: typeof action_id === "string" ? action_id : "",
			source: "reply_check",
		});
		this.ledger.addFromToolResult(result);
		return result;
	}

	/** Propose, let the caller agree, then commit as the reply check does. */
	async proposeAndConfirm(name: string, args: unknown): Promise<ToolResult> {
		const proposed = await this.tool(name, args);
		if (proposed.status !== "needs_confirmation") return proposed;
		await this.callerSays("yes, that's right");
		return this.confirm(proposed.data?.confirmation_id);
	}

	async saveContact(
		name = "Ana Lima",
		phone = "+1 416 555 0101",
	): Promise<void> {
		const result = await this.proposeAndConfirm("save_caller_details", {
			full_name: name,
			phone,
		});
		if (result.status !== "ok")
			throw new Error(`contact not saved: ${JSON.stringify(result)}`);
	}

	/** Pending actions proposed in this call. */
	async actionCount(): Promise<number> {
		const rows = await this.deps.db
			.select({ id: pendingActions.id })
			.from(pendingActions)
			.where(eq(pendingActions.callId, this.callId));
		return rows.length;
	}

	/** One pending action of this call by id; throws when there is none. */
	async actionRow(id: string): Promise<typeof pendingActions.$inferSelect> {
		const [row] = await this.deps.db
			.select()
			.from(pendingActions)
			.where(
				and(eq(pendingActions.id, id), eq(pendingActions.callId, this.callId)),
			);
		if (row === undefined) throw new Error(`no pending action ${id}`);
		return row;
	}

	/** Tasks raised for this call, oldest first. */
	async tasks(): Promise<(typeof tasks.$inferSelect)[]> {
		return this.deps.db
			.select()
			.from(tasks)
			.where(eq(tasks.callId, this.callId))
			.orderBy(asc(tasks.createdAt), asc(tasks.id));
	}

	/** Contacts in the whole database (any call). */
	async contactCount(): Promise<number> {
		const rows = await this.deps.db.select({ id: contacts.id }).from(contacts);
		return rows.length;
	}

	/** Appointments created by the given call. */
	async appointmentsForCall(
		call_id: string,
	): Promise<(typeof appointments.$inferSelect)[]> {
		return this.deps.db
			.select()
			.from(appointments)
			.where(eq(appointments.createdByCallId, call_id));
	}

	/** Audit actions recorded for this call, in order. */
	async auditActions(): Promise<string[]> {
		const rows = await this.deps.db
			.select({ action: auditEvents.action })
			.from(auditEvents)
			.where(eq(auditEvents.callId, this.callId))
			.orderBy(asc(auditEvents.id));
		return rows.map((row) => row.action);
	}
}
