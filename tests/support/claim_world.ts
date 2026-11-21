import { createHash } from "node:crypto";
import { expect } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import type {
	MessageSender,
	OutboundMessage,
} from "../../src/adapters/messaging/port.js";
import type {
	ClaimEffect,
	ClaimFacts,
	ClaimFactsPort,
	ClaimHasher,
	ClaimOwnerTaskPort,
	ClaimPlan,
	ClaimPlannerDeps,
	ClaimPorts,
	ClaimQueuePort,
	ClaimQueueRow,
	ClaimSendErrorCode,
	ClaimSenderPort,
	ClaimSendResult,
	ClaimSkipReason,
	ClaimTransmission,
	DeadReason,
	FailedEffect,
	OwnerTaskEffect,
	SendEffect,
} from "../../src/domain/automations/engine/claim_contract.js";
import { MAX_INBOUND_TEXT_CHARS as TEXT_BOUND } from "../../src/domain/automations/engine/claim_contract.js";
import { SKIP_REASONS } from "../../src/domain/automations/engine/decide.js";
import {
	classifyInbound,
	isOptOutUncertain,
} from "../../src/domain/automations/engine/stops.js";
import {
	approvalFor,
	at,
	basisOf,
	clone,
	expectedKey,
	EMAIL_A as FIXTURE_EMAIL,
	OWNER_PHONE as FIXTURE_OWNER_PHONE,
	PHONE_A as FIXTURE_PHONE_A,
	PHONE_B as FIXTURE_PHONE_B,
	happyInput,
	type Json,
	type Loose,
	type Obj,
	owned,
	run,
} from "../unit/automations/engine/fixtures.js";

/*
 * Test support for the claim-time planner (spec E-21 to E-27): builders of claim inputs
 * from the engine's own happy inputs, a reference of what the planner must hand to
 * decide(), a reference SHA-256 payload hash, and in-memory ports (a queue, a recording
 * sender, a recording owner-task port, a facts reader) that write one shared journal so
 * a test can pin the order of what happened. Nothing here is used by src/.
 *
 * Fictional data only: numbers in the 202-555-01xx range (valid in form, never assigned),
 * addresses at example.com.
 */

export const PHONE_A = "+12025550123";
export const PHONE_B = "+12025550188";
/** Another contact's number. */
export const PHONE_C = "+12025550177";
export const OWNER_PHONE = "+12025550100";
export const EMAIL_A = "pat.example@example.com";
export const EMAIL_OTHER = "sam.other@example.com";
export const MAX_ATTEMPTS = 3;
/** 22:00 on Monday in America/Toronto: inside the fixtures' quiet hours (21:00 to 08:00). */
export const NIGHT = "2026-11-17T03:00:00.000Z";
/** 08:00 on Tuesday in America/Toronto: the end of those quiet hours. */
export const MORNING = "2026-11-17T13:00:00.000Z";

export interface RowObj {
	id: string;
	trigger_id: string;
	idempotency_key: string;
	contact_id: string;
	address: string;
	due_at: string;
	attempts: number;
	/** Times leased, this lease included (contract C7; ruling 5 of review round 2). */
	claims: number;
}

export interface FactsObj {
	candidate: Obj;
	contact_addresses: Json[];
	events: Json[];
	history: Json[];
	consents: Json[];
	approval: Json;
	business: Obj;
	settings: Json;
	switches: Obj;
}

export interface ClaimObj {
	now: string;
	row: RowObj;
	facts: FactsObj;
	retry: { max_attempts: number };
}

/** The engine's happy input with this file's valid fictional numbers. */
export function engineHappy(triggerId: string): Obj {
	const text = JSON.stringify(happyInput(triggerId))
		.replaceAll(FIXTURE_PHONE_A, PHONE_A)
		.replaceAll(FIXTURE_PHONE_B, PHONE_B)
		.replaceAll(FIXTURE_OWNER_PHONE, OWNER_PHONE)
		.replaceAll(FIXTURE_EMAIL, EMAIL_A);
	return JSON.parse(text) as Obj;
}

/** The registry's one owner alert (function 10's outbound trigger). */
export const OWNER_ALERT = "owner_alert";
export const isOwnerAlertTrigger = (triggerId: string): boolean =>
	triggerId === OWNER_ALERT;

/** Mirrors decide.ts needsPerSendApproval (E-06). */
export function needsPerSend(triggerId: string): boolean {
	const { trigger } = owned(triggerId);
	return (
		trigger.tier === 4 ||
		trigger.offer !== "none" ||
		trigger.states_money === "beyond_approved_quote" ||
		trigger.owner_approval === "each_send"
	);
}

export function keyOfCandidate(triggerId: string, candidate: Obj): string {
	return expectedKey({
		trigger_id: triggerId,
		contact_id: String(at(candidate, "contact").id),
		subject_id: String(at(candidate, "subject").id),
		occurrence: String(candidate.occurrence),
	});
}

/** The claimed row as a history row (what a fresh read of the queue shows for it). */
export function ownHistoryRow(claim: ClaimObj, status = "leased"): Obj {
	return {
		idempotency_key: claim.row.idempotency_key,
		trigger_id: claim.row.trigger_id,
		contact_id: claim.row.contact_id,
		subject_id: String(at(claim.facts.candidate, "subject").id),
		address: claim.row.address,
		at: claim.now,
		status,
	};
}

/**
 * A claim that must send: the engine's happy input for the trigger, read fresh, with the
 * claimed row itself in history (as a fresh read of the queue shows it) and the contact's
 * three addresses. `channel: "email"` makes the candidate an email one.
 */
export function claimFor(
	triggerId: string,
	options: { switchKey?: string; channel?: "sms" | "email" } = {},
): ClaimObj {
	const engine = engineHappy(triggerId);
	if (options.switchKey !== undefined)
		engine.switches = { [options.switchKey]: true };
	const owner = basisOf(triggerId) === "owner_internal";
	const candidate = at(engine, "candidate");
	const contact = at(candidate, "contact");
	if (options.channel === "email") {
		contact.channel = "email";
		contact.address = EMAIL_A;
		for (const record of engine.consents as Obj[]) {
			record.channel = "email";
			record.address = EMAIL_A;
		}
	}
	const row: RowObj = {
		id: "row-1",
		trigger_id: triggerId,
		idempotency_key: keyOfCandidate(triggerId, candidate),
		contact_id: String(contact.id),
		address: String(contact.address),
		due_at: String(candidate.due_at),
		attempts: 0,
		/* A claimed row: the lease statement has counted this lease. */
		claims: 1,
	};
	const claim: ClaimObj = {
		now: String(engine.now),
		row,
		facts: {
			candidate,
			contact_addresses: owner
				? [{ address: OWNER_PHONE, channel: "sms" }]
				: [
						{ address: PHONE_A, channel: "sms" },
						{ address: PHONE_B, channel: "sms" },
						{ address: EMAIL_A, channel: "email" },
					],
			events: [],
			history: [],
			consents: engine.consents as Json[],
			approval: null,
			business: at(engine, "business"),
			settings: engine.settings ?? null,
			switches: at(engine, "switches"),
		},
		retry: { max_attempts: MAX_ATTEMPTS },
	};
	claim.facts.history.push(ownHistoryRow(claim));
	return claim;
}

/** Moves the claim instant, with the candidate started and due an hour before it. */
export function atInstant(claim: ClaimObj, now: string): ClaimObj {
	claim.now = now;
	const earlier = new Date(Date.parse(now) - 3_600_000).toISOString();
	claim.facts.candidate.started_at = earlier;
	claim.facts.candidate.due_at = earlier;
	claim.row.due_at = earlier;
	for (const row of claim.facts.history as Obj[])
		if (row.idempotency_key === claim.row.idempotency_key) row.at = now;
	return claim;
}

/*
 * C5 as amended by ruling 6 (review round 2): the claimed key's in-flight rows and its
 * rows that delivered nothing (failed, cancelled) are left out; sent, skipped and dead stay.
 */
const IN_FLIGHT: ReadonlySet<Json | undefined> = new Set([
	"queued",
	"leased",
	"pending_approval",
	"approved",
	"failed",
	"cancelled",
]);

const plainOf = (value: Json | undefined): Obj =>
	value !== null &&
	value !== undefined &&
	typeof value === "object" &&
	!Array.isArray(value)
		? value
		: {};
const isPlain = (value: Json | undefined): boolean =>
	value !== null &&
	value !== undefined &&
	typeof value === "object" &&
	!Array.isArray(value);

/**
 * Whether an address in a claim that is already in normal form HAS a normal form: E.164,
 * or a lower-case email of two labels at least. For inputs in normal form only (the
 * references below); the rule itself is C1 and C2, pinned by the claim_*normalise files.
 */
export function inNormalForm(address: Json | undefined): boolean {
	return (
		typeof address === "string" &&
		(/^\+[1-9][0-9]{6,14}$/.test(address) ||
			/^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(address))
	);
}

/**
 * C3 as amended by ruling 1 of review round 3, for a customer trigger and inputs in normal
 * form: "attributed", "another" or "unattributed" (an item that is no plain object is
 * "attributed": it reaches the engine, which refuses it).
 */
export function attributionOf(
	claim: ClaimObj,
	item: Json,
): "attributed" | "another" | "unattributed" {
	if (!isPlain(item)) return "attributed";
	const e = plainOf(item);
	const contact = at(claim.facts.candidate, "contact");
	if (e.contact_id === contact.id) return "attributed";
	if (!inNormalForm(e.address)) return "unattributed";
	const addresses = new Set<Json | undefined>([
		contact.address,
		...claim.facts.contact_addresses
			.map((a) => plainOf(a).address)
			.filter(inNormalForm),
	]);
	return addresses.has(e.address) ? "attributed" : "another";
}

const DEFINITE: ReadonlySet<Json | undefined> = new Set([
	"stop_keyword",
	"opt_out",
	"owner_console_opt_out",
]);

/**
 * C3 (b), (c) and C8 as amended by ruling 2 of review round 3, for inputs in normal form:
 * the dedupe keys of the unattributed events that would hold a customer's claim (kept,
 * not an opt_in, not cleared by the owner by id), one per distinct key. [] for the owner
 * alert and the STOP confirmation, which no unattributed event holds.
 */
export function unattributedHoldKeys(claim: ClaimObj): string[] {
	const { row, facts } = claim;
	if (
		isOwnerAlertTrigger(row.trigger_id) ||
		row.trigger_id === "keyword_answer"
	)
		return [];
	const cleared = new Set<Json | undefined>(
		facts.events
			.map(plainOf)
			.filter((e) => e.kind === "owner_cleared_opt_out")
			.map((e) => e.clears_event_id),
	);
	const keys = new Set<string>();
	for (const item of facts.events) {
		if (attributionOf(claim, item) !== "unattributed") continue;
		const e = plainOf(item);
		const words = INBOUND_TEXT_KINDS.has(e.kind)
			? typeof e.text === "string" && e.text.length > TEXT_BOUND
				? "stop_uncertain"
				: classifyInbound(e.text)
			: "other";
		const holds =
			DEFINITE.has(e.kind) || words === "stop" || words === "stop_uncertain";
		if (!holds) continue;
		if (
			typeof e.id === "string" &&
			SAFE_ID_SHAPE.test(e.id) &&
			cleared.has(e.id)
		)
			continue;
		keys.add(
			typeof e.id === "string" &&
				SAFE_ID_SHAPE.test(e.id) &&
				!/^[0-9]+$/.test(e.id)
				? `claim:unattributed:event:${e.id}`
				: `claim:${row.trigger_id}:subject:${String(at(facts.candidate, "subject").id)}:opt_out_unattributed`,
		);
	}
	return [...keys];
}

/* C14 (ruling 9 of review round 3): the status that blocks most, per key. */
const BLOCKING_RANK: Readonly<Record<string, number>> = {
	sent: 6,
	dead: 5,
	skipped: 4,
	queued: 3,
	leased: 3,
	pending_approval: 3,
	approved: 3,
	failed: 2,
	cancelled: 1,
};

/**
 * C14: history with one row per idempotency key (other than the claimed row's), of the
 * status that blocks most, and without the keys whose rows hold no transmission (dead or
 * failed at most). Rows that are not well-formed records stay as they are.
 */
export function historyOnceOf(history: Json[], rowKey: string): Json[] {
	const best = new Map<string, Obj>();
	const out: Json[] = [];
	for (const item of history) {
		const h = plainOf(item);
		const key = h.idempotency_key;
		const status = typeof h.status === "string" ? h.status : "";
		if (
			!isPlain(item) ||
			typeof key !== "string" ||
			key === rowKey ||
			!(status in BLOCKING_RANK)
		) {
			out.push(item);
			continue;
		}
		const kept = best.get(key);
		if (
			kept === undefined ||
			(BLOCKING_RANK[status] ?? 0) > (BLOCKING_RANK[String(kept.status)] ?? 0)
		)
			best.set(key, h);
	}
	for (const h of best.values())
		if (h.status !== "dead" && h.status !== "failed") out.push(h);
	return out;
}

/**
 * The reference of rules C3 to C5 and C14 for inputs that are already in normal form:
 * what the planner must hand to decide(). Customer triggers get the events attributed to
 * the contact (C3 as amended by review round 3: unattributed events never reach the
 * engine); the owner alert gets every event. The claimed row's own in-flight rows are
 * left out of history, and one message counts once (C14).
 */
export function engineInputOf(claim: ClaimObj): Obj {
	const { facts, row } = claim;
	const plain = plainOf;
	let events = facts.events;
	if (!isOwnerAlertTrigger(row.trigger_id))
		events = facts.events.filter(
			(e) => attributionOf(claim, e) === "attributed",
		);
	/* C2: the engine is handed at most MAX_INBOUND_TEXT_CHARS characters of an event's text. */
	events = events.map((e) => {
		const item = plain(e);
		return typeof item.text === "string" && item.text.length > TEXT_BOUND
			? { ...item, text: item.text.slice(0, TEXT_BOUND) }
			: e;
	});
	const history = historyOnceOf(
		facts.history.filter((h) => {
			const item = plain(h);
			return !(
				item.idempotency_key === row.idempotency_key &&
				IN_FLIGHT.has(item.status)
			);
		}),
		row.idempotency_key,
	);
	return {
		trigger_id: row.trigger_id,
		switches: facts.switches,
		settings: facts.settings,
		candidate: facts.candidate,
		consents: facts.consents,
		events,
		history,
		business: facts.business,
		approval: facts.approval,
		now: claim.now,
	};
}

const INBOUND_TEXT_KINDS: ReadonlySet<Json | undefined> = new Set([
	"inbound_message",
	"reply",
	"inbound_contact",
]);

/**
 * The reference of ruling A (contract C2): among a customer trigger's scoped events, an
 * over-long text of an inbound kind stands as an uncertain STOP stands in the engine
 * (lifted by a later opt-in for its address or by the owner's clearing by name). Asked
 * of the engine's own isOptOutUncertain, with each over-long text replaced by words that
 * are an uncertain STOP and every other inbound text by ordinary words.
 */
export function longTextHeld(claim: ClaimObj): boolean {
	if (isOwnerAlertTrigger(claim.row.trigger_id)) return false;
	const scoped = engineInputOf({
		...claim,
		facts: {
			...claim.facts,
			events: claim.facts.events.map((e) =>
				e !== null &&
				typeof e === "object" &&
				!Array.isArray(e) &&
				INBOUND_TEXT_KINDS.has(e.kind) &&
				typeof e.text === "string"
					? {
							...e,
							text:
								e.text.length > TEXT_BOUND ? "can you stop" : "ordinary words",
						}
					: e,
			),
		},
	}).events;
	return isOptOutUncertain({ events: scoped, now: claim.now });
}

/** Whether ruling A's hold replaces this engine decision: everything after the engine's own hold. */
export function holdReplaces(decision: Loose): boolean {
	return (
		decision.outcome !== "skip" ||
		(SKIP_REASONS as readonly string[]).indexOf(String(decision.reason)) >
			SKIP_REASONS.indexOf("opt_out_uncertain")
	);
}

/** What decide() says for the reference engine input. */
export function referenceDecision(claim: ClaimObj): Loose {
	return run(engineInputOf(claim));
}

/** The payload a send transmits (E-27; ruling S4's parts), for a claim in normal form. */
export function refPayload(claim: ClaimObj): Obj {
	const contact = at(claim.facts.candidate, "contact");
	const message = at(claim.facts.candidate, "message");
	const version = message.template_version;
	return {
		message,
		to: { address: contact.address ?? null, channel: contact.channel ?? null },
		sender: claim.facts.business.name ?? null,
		template_version: typeof version === "string" ? version : null,
	};
}

/**
 * Canonical JSON: keys sorted, no white space, members that are undefined left out (the
 * form src/domain/confirmation/hash.ts uses, for plain JSON data).
 */
export function canonicalJson(value: Json): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value))
		return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
	const parts: string[] = [];
	for (const key of Object.keys(value).sort()) {
		const item = value[key];
		if (item !== undefined)
			parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
	}
	return `{${parts.join(",")}}`;
}

/** The reference payload hash: SHA-256 of the canonical JSON's UTF-8 bytes, lower-case hex. */
export function refSha(payload: Json): string {
	return createHash("sha256")
		.update(canonicalJson(payload), "utf8")
		.digest("hex");
}

/** The approval that approves exactly this claim's send: decide's hash and the SHA-256. */
export function approvalOf(claim: ClaimObj, overrides: Obj = {}): Obj {
	return {
		...approvalFor(engineInputOf(claim)),
		payload_sha256: refSha(refPayload(claim)),
		...overrides,
	};
}

/**
 * What a send's on_failure must be: null for a customer message; for the owner alert the
 * urgent task the runner raises if the transmission fails (an asymmetric matcher: the
 * dedupe key is the implementation's to choose).
 */
export function onFailureOf(claim: ClaimObj): unknown {
	if (!isOwnerAlertTrigger(claim.row.trigger_id)) return null;
	return expect.objectContaining({
		kind: "owner_task",
		urgency: "urgent",
		reason: "owner_alert_failed",
		trigger_id: OWNER_ALERT,
		subject_id: at(claim.facts.candidate, "subject").id,
	});
}

/**
 * The tests' own SHA-256 (node:crypto), independent of src/adapters/hash/sha256.ts, which
 * claim_payload_hash.test.ts checks against it.
 */
export const refHasher: ClaimHasher = (canonical) =>
	createHash("sha256").update(canonical, "utf8").digest("hex");

/**
 * Another algorithm altogether (SHA-512, cut to the same 64 lower-case hex characters): a
 * well-formed hasher that never agrees with SHA-256.
 */
export const otherHasher: ClaimHasher = (canonical) =>
	createHash("sha512").update(canonical, "utf8").digest("hex").slice(0, 64);

/** A hasher that records what it was asked to hash, in order. */
export function spyHasher(inner: ClaimHasher = refHasher): {
	readonly calls: unknown[];
	readonly deps: ClaimPlannerDeps;
} {
	const calls: unknown[] = [];
	const hash: ClaimHasher = (canonical) => {
		calls.push(canonical);
		return inner(canonical);
	};
	return { calls, deps: { hash } };
}

/** What the planner is given besides its input, in every test that does not say otherwise. */
export const PLAN_DEPS: ClaimPlannerDeps = Object.freeze({ hash: refHasher });

export const planOf = (
	plan: (input: unknown, deps: ClaimPlannerDeps) => ClaimPlan,
	claim: ClaimObj,
	deps: ClaimPlannerDeps = PLAN_DEPS,
): ClaimPlan => plan(clone(claim) as unknown, deps);

/** The plan's effects that are not owner tasks. Rule C10 says there is exactly one. */
export function dispositions(plan: ClaimPlan): ClaimEffect[] {
	return plan.effects.filter((e) => e.kind !== "owner_task");
}

export function ownerTasksOf(plan: ClaimPlan): OwnerTaskEffect[] {
	return plan.effects.filter(
		(e): e is OwnerTaskEffect => e.kind === "owner_task",
	);
}

export function sendsOf(plan: ClaimPlan): SendEffect[] {
	return plan.effects.filter((e): e is SendEffect => e.kind === "send");
}

/* ---------------------------------------------------------------------------------
 * In-memory ports. Every port call appends to one journal, in the order it happened.
 * ------------------------------------------------------------------------------- */

export type QueueState =
	| "queued"
	| "leased"
	| "sent"
	| "skipped"
	| "dead"
	| "pending_approval";

export interface MemoryRow extends RowObj {
	subject_id: string;
	state: QueueState;
	last_error_code: string | null;
	closed_reason: string | null;
	provider_message_id: string | null;
	sent_payload_hash: string | null;
	updated_at: string;
}

type QueueOp = keyof ClaimQueuePort;

/** follow_up_queue in memory (spec E-20): claim leases a due row; an expired lease re-queues it. */
export class MemoryQueue implements ClaimQueuePort {
	readonly rows: MemoryRow[] = [];
	private readonly failing = new Map<QueueOp, number>();

	constructor(
		private readonly journal: string[],
		private readonly clock: ManualClock,
	) {}

	enqueue(row: RowObj, subjectId: string): void {
		this.rows.push({
			...row,
			/* Never leased yet: the lease statement counts each lease (claim()). */
			claims: 0,
			subject_id: subjectId,
			state: "queued",
			last_error_code: null,
			closed_reason: null,
			provider_message_id: null,
			sent_payload_hash: null,
			updated_at: this.clock.now().toISOString(),
		});
	}

	get(id: string): MemoryRow {
		const row = this.rows.find((r) => r.id === id);
		if (row === undefined) throw new Error(`no queue row ${id}`);
		return row;
	}

	/** The first queued row that is due, leased; null when none is. */
	claim(): ClaimQueueRow | null {
		const now = this.clock.now().getTime();
		const row = this.rows.find(
			(r) => r.state === "queued" && Date.parse(r.due_at) <= now,
		);
		if (row === undefined) return null;
		row.state = "leased";
		/* The lease statement increments claims in the same write (ruling 5). */
		row.claims += 1;
		this.journal.push(`queue.claim:${row.id}`);
		return this.snapshot(row.id);
	}

	/** The row as a worker holds it (a frozen copy: later changes do not reach it). */
	snapshot(id: string): ClaimQueueRow {
		const row = this.get(id);
		return Object.freeze({
			id: row.id,
			trigger_id: row.trigger_id,
			idempotency_key: row.idempotency_key,
			contact_id: row.contact_id,
			address: row.address,
			due_at: row.due_at,
			attempts: row.attempts,
			claims: row.claims,
		});
	}

	/** Every lease is treated as expired: leased rows return to the queue (a crashed worker). */
	expireLeases(): void {
		for (const row of this.rows)
			if (row.state === "leased") row.state = "queued";
	}

	/** The next `times` calls of this port method throw (the database went away). */
	failNext(op: QueueOp, times = 1): void {
		this.failing.set(op, times);
	}

	/**
	 * The row when this worker still holds its lease; null when it does not (the write is
	 * then a no-op, as `UPDATE ... WHERE state = 'leased'` is: a late worker cannot undo
	 * what another already wrote).
	 */
	private enter(op: QueueOp, id: string): MemoryRow | null {
		const left = this.failing.get(op) ?? 0;
		if (left > 0) {
			this.failing.set(op, left - 1);
			this.journal.push(`queue.${op}:threw`);
			throw new Error(`queue.${op} failed`);
		}
		const row = this.get(id);
		if (row.state !== "leased") {
			this.journal.push(`queue.${op}:stale`);
			return null;
		}
		this.journal.push(`queue.${op}`);
		row.updated_at = this.clock.now().toISOString();
		return row;
	}

	/** Returns a row waiting for approval to the queue (the owner approved or the test says so). */
	release(id: string): void {
		this.get(id).state = "queued";
	}

	async markSent(
		row_id: string,
		sent: {
			idempotency_key: string;
			provider_message_id: string | null;
			payload_hash: string;
		},
	): Promise<void> {
		const row = this.enter("markSent", row_id);
		if (row === null) return;
		row.state = "sent";
		row.provider_message_id = sent.provider_message_id;
		row.sent_payload_hash = sent.payload_hash;
	}

	async reschedule(row_id: string, not_before: string): Promise<void> {
		const row = this.enter("reschedule", row_id);
		if (row === null) return;
		row.state = "queued";
		row.due_at = not_before;
	}

	async markSkipped(row_id: string, reason: ClaimSkipReason): Promise<void> {
		const row = this.enter("markSkipped", row_id);
		if (row === null) return;
		row.state = "skipped";
		row.closed_reason = reason;
	}

	async markFailed(row_id: string, error_code: string): Promise<void> {
		const row = this.enter("markFailed", row_id);
		if (row === null) return;
		row.state = "queued";
		row.attempts += 1;
		row.last_error_code = error_code;
	}

	async markDead(row_id: string, reason: DeadReason): Promise<void> {
		const row = this.enter("markDead", row_id);
		if (row === null) return;
		row.state = "dead";
		row.closed_reason = reason;
	}

	async awaitApproval(row_id: string): Promise<void> {
		const row = this.enter("awaitApproval", row_id);
		if (row === null) return;
		row.state = "pending_approval";
	}
}

export type SenderStep = "ok" | ClaimSendErrorCode | Error;

/**
 * A recording fake sender (tests only; src/ keeps the disabled sender as its only one).
 * It records every transmission it is asked for and delivers each idempotency key once:
 * a second transmission under a key already delivered is a no-op that answers as the
 * first did. `script` gives the outcome of each next call; `otherwise` of all later ones.
 */
export class RecordingSender implements ClaimSenderPort {
	readonly calls: ClaimTransmission[] = [];
	readonly delivered = new Map<string, ClaimTransmission>();
	script: SenderStep[] = [];
	otherwise: SenderStep = "ok";

	constructor(private readonly journal: string[]) {}

	async transmit(transmission: ClaimTransmission): Promise<ClaimSendResult> {
		this.journal.push("sender.transmit:start");
		const copy = structuredClone(transmission);
		this.calls.push(copy);
		/* The provider answers later: anything not awaited overtakes it in the journal. */
		await null;
		await null;
		await null;
		const step = this.script.shift() ?? this.otherwise;
		if (step instanceof Error) {
			this.journal.push("sender.transmit:threw");
			throw step;
		}
		if (step !== "ok") {
			this.journal.push("sender.transmit:refused");
			return {
				ok: false,
				error: { code: step, message: "the fake sender refused" },
			};
		}
		const key = transmission.idempotency_key;
		if (!this.delivered.has(key)) this.delivered.set(key, copy);
		this.journal.push("sender.transmit:end");
		return { ok: true, value: { provider_message_id: `fake:${key}` } };
	}
}

/** The claim sender port over the messaging port (so the disabled sender can be driven). */
export class MessagingPortSender implements ClaimSenderPort {
	readonly asked: OutboundMessage[] = [];

	constructor(private readonly inner: MessageSender) {}

	async transmit(transmission: ClaimTransmission): Promise<ClaimSendResult> {
		const message: OutboundMessage = {
			channel: transmission.payload.to.channel,
			to: transmission.payload.to.address,
			body: "(rendered from the approved template elsewhere)",
			idempotency_key: transmission.idempotency_key,
		};
		this.asked.push(message);
		return this.inner.send(message);
	}
}

export class RecordingOwnerTasks implements ClaimOwnerTaskPort {
	readonly raised: OwnerTaskEffect[] = [];

	constructor(private readonly journal: string[]) {}

	async raise(task: OwnerTaskEffect): Promise<void> {
		this.journal.push("owner_tasks.raise");
		this.raised.push(structuredClone(task));
	}
}

/**
 * One claim's world: the queue holding its row, the facts a fresh read gives (the tests
 * change `facts` between claims: that is "what arrived in between"), the fakes and the
 * journal. `facts.history` holds the other rows; the queue's own rows are added on read.
 */
export class ClaimWorld {
	readonly journal: string[] = [];
	readonly clock: ManualClock;
	readonly queue: MemoryQueue;
	readonly sender: RecordingSender;
	readonly ownerTasks: RecordingOwnerTasks;
	readonly facts: FactsObj;
	reads = 0;
	failReads = 0;
	readonly ports: ClaimPorts;

	constructor(claim: ClaimObj) {
		this.clock = new ManualClock(new Date(claim.now));
		this.queue = new MemoryQueue(this.journal, this.clock);
		this.sender = new RecordingSender(this.journal);
		this.ownerTasks = new RecordingOwnerTasks(this.journal);
		this.facts = clone(claim.facts);
		this.facts.history = this.facts.history.filter(
			(h) => (h as Obj).idempotency_key !== claim.row.idempotency_key,
		);
		this.queue.enqueue(
			clone(claim.row),
			String(at(claim.facts.candidate, "subject").id),
		);
		const factsPort: ClaimFactsPort = {
			read: async () => {
				this.journal.push("facts.read");
				this.reads += 1;
				if (this.failReads > 0) {
					this.failReads -= 1;
					throw new Error("the database went away");
				}
				return this.read();
			},
		};
		this.ports = {
			facts: factsPort,
			queue: this.queue,
			sender: this.sender,
			owner_tasks: this.ownerTasks,
			clock: this.clock,
			hasher: refHasher,
		};
	}

	/** A fresh read: the facts as they are now, with the queue's rows in history. */
	read(): ClaimFacts {
		const queueRows: Obj[] = this.queue.rows.map((row) => ({
			idempotency_key: row.idempotency_key,
			trigger_id: row.trigger_id,
			contact_id: row.contact_id,
			subject_id: row.subject_id,
			address: row.address,
			at: row.updated_at,
			status: row.state,
		}));
		const facts = clone(this.facts);
		facts.history = [...facts.history, ...queueRows];
		return facts as unknown as ClaimFacts;
	}

	/** Ports with another sender (the journal and the rest are shared). */
	portsWith(sender: ClaimSenderPort): ClaimPorts {
		return { ...this.ports, sender };
	}

	/** Leases the due row; fails the test when none is due. */
	claim(): ClaimQueueRow {
		const row = this.queue.claim();
		if (row === null) throw new Error("no row is due");
		return row;
	}

	index(entry: string): number {
		return this.journal.indexOf(entry);
	}
}

/* ---------------------------------------------------------------------------------
 * Added for review round 2 (rulings 1 to 9 of 2026-11-21; contract C3, C5, C7, C8, C11
 * to C13). Used by the claim_review_*.test.ts files only.
 * ------------------------------------------------------------------------------- */

/** read.ts safeId's shape: what an id in an owner task may look like (C8). */
export const SAFE_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/** The plan's faults (C12): its `failed` dispositions. */
export function faultsOf(plan: ClaimPlan): FailedEffect[] {
	return plan.effects.filter((e): e is FailedEffect => e.kind === "failed");
}

/**
 * A hasher that answers as `inner` except on the calls named in `throwOn` (counted from
 * 1, over the hasher's whole life), where it throws; and, from call `switchAt` on,
 * answers as `after`. It records how often it was called.
 */
export function scriptedHasher(
	options: {
		throwOn?: readonly number[];
		switchAt?: number;
		after?: ClaimHasher;
		inner?: ClaimHasher;
	} = {},
): { hash: ClaimHasher; readonly calls: () => number } {
	let n = 0;
	const inner = options.inner ?? refHasher;
	const hash: ClaimHasher = (canonical) => {
		n += 1;
		if (options.throwOn?.includes(n) === true)
			throw new Error(`the hasher failed on call ${n}`);
		if (
			options.switchAt !== undefined &&
			options.after !== undefined &&
			n >= options.switchAt
		)
			return options.after(canonical);
		return inner(canonical);
	};
	return { hash, calls: () => n };
}

/**
 * A sender that answers exactly what it is given (any shape, typed or not), writing the
 * shared journal as RecordingSender does. For answers RecordingSender cannot give.
 */
export class AnsweringSender implements ClaimSenderPort {
	readonly calls: ClaimTransmission[] = [];

	constructor(
		private readonly journal: string[],
		private readonly answer: () => unknown,
	) {}

	async transmit(transmission: ClaimTransmission): Promise<ClaimSendResult> {
		this.journal.push("sender.transmit:start");
		this.calls.push(structuredClone(transmission));
		await null;
		const answer = this.answer();
		this.journal.push("sender.transmit:end");
		return answer as ClaimSendResult;
	}
}

/** The STOP event a confirmation claim answers, and when it was recorded. */
export const CONFIRMED_STOP_ID = "stop-event-1";
export const CONFIRMATION_TEMPLATE_ID = "tpl_stop_confirmation";

/**
 * A STOP confirmation claim that must send (C11): the builder of
 * claim_stop_confirmation.test.ts, with the template configured (ruling 3) and the row
 * leased once (ruling 5). `occurrence` changes the candidate's occurrence and the row's
 * key with it, so the row still agrees with the candidate (C6).
 */
export function confirmationClaim(
	options: { occurrence?: string; now?: string; stopAt?: string } = {},
): ClaimObj {
	const now = options.now ?? "2026-11-16T17:00:00.000Z";
	const stopAt =
		options.stopAt ?? new Date(Date.parse(now) - 60_000).toISOString();
	const occurrence = options.occurrence ?? "stop_confirmation";
	const contactId = "0b6f3c2e-1a4d-4e8f-9c2b-5d7e8f9a0b1c";
	const claim: ClaimObj = {
		now,
		row: {
			id: "row-1",
			trigger_id: "keyword_answer",
			idempotency_key: expectedKey({
				trigger_id: "keyword_answer",
				contact_id: contactId,
				subject_id: CONFIRMED_STOP_ID,
				occurrence,
			}),
			contact_id: contactId,
			address: PHONE_A,
			due_at: stopAt,
			attempts: 0,
			claims: 1,
		},
		facts: {
			candidate: {
				contact: {
					id: contactId,
					address: PHONE_A,
					channel: "sms",
					timezone: "America/Toronto",
					erased_at: null,
				},
				subject: {
					entity: "inbound message",
					id: CONFIRMED_STOP_ID,
					contact_id: contactId,
				},
				occurrence,
				started_at: stopAt,
				due_at: stopAt,
				latest_at: null,
				message: {
					template_id: CONFIRMATION_TEMPLATE_ID,
					template_approved: true,
					required_facts: [],
					facts: {},
				},
				offer_policy: null,
				run_approval: null,
			},
			contact_addresses: [
				{ address: PHONE_A, channel: "sms" },
				{ address: PHONE_B, channel: "sms" },
			],
			events: [
				{
					kind: "inbound_message",
					at: stopAt,
					id: CONFIRMED_STOP_ID,
					address: PHONE_A,
					text: "STOP",
				},
			],
			history: [],
			consents: [],
			approval: null,
			business: {
				name: "Example Renovations",
				timezone: "America/Toronto",
				quiet_hours: { start: "21:00", end: "08:00" },
				owner_alert_addresses: [],
				stop_confirmation_template_id: CONFIRMATION_TEMPLATE_ID,
			},
			settings: null,
			switches: {},
		},
		retry: { max_attempts: MAX_ATTEMPTS },
	};
	claim.facts.history.push(ownHistoryRow(claim));
	return claim;
}

/** Runs claims of the world's row until none is due, expiring leases a rejected run left. */
export async function drain(
	world: ClaimWorld,
	runOne: (row: ClaimQueueRow) => Promise<unknown>,
	bound = 20,
): Promise<number> {
	let rounds = 0;
	for (;;) {
		world.queue.expireLeases();
		const row = world.queue.claim();
		if (row === null) return rounds;
		rounds += 1;
		if (rounds > bound) throw new Error("the row was claimed without bound");
		await runOne(row).catch(() => undefined);
	}
}
