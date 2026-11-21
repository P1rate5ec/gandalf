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
	OwnerTaskEffect,
	SendEffect,
} from "../../src/domain/automations/engine/claim_contract.js";
import { MAX_INBOUND_TEXT_CHARS as TEXT_BOUND } from "../../src/domain/automations/engine/claim_contract.js";
import { SKIP_REASONS } from "../../src/domain/automations/engine/decide.js";
import { isOptOutUncertain } from "../../src/domain/automations/engine/stops.js";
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

const IN_FLIGHT: ReadonlySet<Json | undefined> = new Set([
	"queued",
	"leased",
	"pending_approval",
	"approved",
]);

/**
 * The reference of rules C3 to C5 for inputs that are already in normal form: what the
 * planner must hand to decide(). Customer triggers get the events scoped to the contact
 * across its addresses; the owner alert gets every event. The claimed row's own in-flight
 * rows are left out of history.
 */
export function engineInputOf(claim: ClaimObj): Obj {
	const { facts, row } = claim;
	const plain = (value: Json): Obj =>
		value !== null && typeof value === "object" && !Array.isArray(value)
			? value
			: {};
	let events = facts.events;
	if (!isOwnerAlertTrigger(row.trigger_id)) {
		const contact = at(facts.candidate, "contact");
		const addresses = new Set<Json | undefined>([
			contact.address,
			...facts.contact_addresses.map((a) => plain(a).address),
		]);
		const mine = (e: Obj): boolean =>
			e.contact_id === contact.id ||
			(typeof e.address === "string" && addresses.has(e.address)) ||
			((e.contact_id === undefined || e.contact_id === null) &&
				(e.address === undefined || e.address === null));
		/* An item that is not a plain object names nobody: it is kept for the engine to judge. */
		events = facts.events.filter((e) => mine(plain(e)));
	}
	/* C2: the engine is handed at most MAX_INBOUND_TEXT_CHARS characters of an event's text. */
	events = events.map((e) => {
		const item = plain(e);
		return typeof item.text === "string" && item.text.length > TEXT_BOUND
			? { ...item, text: item.text.slice(0, TEXT_BOUND) }
			: e;
	});
	const history = facts.history.filter((h) => {
		const item = plain(h);
		return !(
			item.idempotency_key === row.idempotency_key && IN_FLIGHT.has(item.status)
		);
	});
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
			provider_message_id: string;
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
