import { decide } from "../../../../src/domain/automations/engine/decide.js";
import {
	AUTOMATION_FUNCTIONS,
	type AutomationFunction,
	type Trigger,
} from "../../../../src/domain/automations/index.js";
import { stablePayloadHash } from "../../../../src/domain/confirmation/hash.js";

/*
 * Shared plain data for the follow-up engine's frozen tests (spec
 * docs/superpowers/specs/2026-11-15-follow-up-engine-and-job-record.md, section 3).
 * Everything is read from the registry; nothing here decides. The engine's inputs are
 * plain data: instants are ISO 8601 strings with an explicit zone, and every public
 * function accepts `unknown` (it must never throw on any input).
 *
 * Fictional data only: names from example.com, numbers in the 555 range.
 */

/** 12:00 in America/Toronto on a Monday (EST, UTC-5). Outside the quiet hours below. */
export const NOW = "2026-11-16T17:00:00.000Z";
export const TZ = "America/Toronto";
/** Quiet from 21:00 to 08:00 recipient-local (wraps midnight). */
export const QUIET = Object.freeze({ start: "21:00", end: "08:00" });

export const CONTACT_ID = "0b6f3c2e-1a4d-4e8f-9c2b-5d7e8f9a0b1c";
export const OTHER_CONTACT_ID = "1c7a4d3f-2b5e-4f9a-8d3c-6e8f9a0b1c2d";
export const OWNER_CONTACT_ID = "owner";
export const SUBJECT_ID = "2d8b5e4a-3c6f-4a0b-9e4d-7f9a0b1c2d3e";
export const OTHER_SUBJECT_ID = "3e9c6f5b-4d7a-4b1c-8f5e-8a0b1c2d3e4f";
export const PHONE_A = "+15555550123";
export const PHONE_B = "+15555550188";
export const OWNER_PHONE = "+15555550100";
export const EMAIL_A = "pat.example@example.com";
export const BUSINESS_NAME = "Example Renovations";
export const POLICY_VERSION = "policy-v1";

export type Json =
	| null
	| boolean
	| number
	| string
	| Json[]
	| { [key: string]: Json };
export type Obj = { [key: string]: Json };

/** The decision, read loosely: tests check fields and exact key sets themselves. */
export interface Loose {
	outcome: string;
	reason?: string;
	not_before?: string;
	idempotency_key: string | null;
	payload_hash?: string;
	audit: {
		trigger_id: string | null;
		function_number: number | null;
		switch_key: string | null;
		safety_path: string | null;
		consent_record_id: string | null;
		approval_id: string | null;
		stop: string | null;
		cap: string | null;
		fact: string | null;
		missing_facts: string[];
		unbounded: boolean;
	};
}

export function run(input: unknown): Loose {
	return decide(input) as unknown as Loose;
}

export interface Owned {
	trigger: Trigger;
	owners: AutomationFunction[];
}

/** Every (function, trigger) pair of the registry, in registry order. */
export function triggerEntries(): Array<{
	fn: AutomationFunction;
	trigger: Trigger;
}> {
	return AUTOMATION_FUNCTIONS.flatMap((fn) =>
		fn.triggers.map((trigger) => ({ fn, trigger })),
	);
}

/** Trigger id to the trigger and its owning functions, sorted by number. */
export function distinctTriggers(): Map<string, Owned> {
	const map = new Map<string, Owned>();
	const sorted = [...AUTOMATION_FUNCTIONS].sort((a, b) => a.number - b.number);
	for (const fn of sorted)
		for (const trigger of fn.triggers) {
			const found = map.get(trigger.id);
			if (found) found.owners.push(fn);
			else map.set(trigger.id, { trigger, owners: [fn] });
		}
	return map;
}

export function owned(triggerId: string): Owned {
	const found = distinctTriggers().get(triggerId);
	if (found === undefined) throw new Error(`no trigger ${triggerId}`);
	return found;
}

export function fn(number: number): AutomationFunction {
	const found = AUTOMATION_FUNCTIONS.find((f) => f.number === number);
	if (found === undefined) throw new Error(`no function ${number}`);
	return found;
}

/** Inbound triggers keep the tier of the call's tool and send nothing themselves. */
export const isOutbound = (t: Trigger): boolean =>
	t.owner_approval !== "inbound_tool_tiers_apply";

export const outboundTriggerIds = (): string[] =>
	[...distinctTriggers().values()]
		.filter((o) => isOutbound(o.trigger))
		.map((o) => o.trigger.id);

/** The strictest consent basis among the trigger's owners (they are equal today). */
export function basisOf(triggerId: string): string {
	const bases = owned(triggerId).owners.map((f) => f.consent.basis);
	for (const b of [
		"owner_internal",
		"marketing",
		"service_message",
		"transactional_reply",
		"inbound_call",
	])
		if (bases.includes(b as never)) return b;
	return "unknown";
}

export function purposeFor(basis: string): string {
	if (basis === "marketing") return "marketing";
	if (basis === "service_message") return "service";
	return "transactional";
}

export function addMs(iso: string, ms: number): string {
	return new Date(Date.parse(iso) + ms).toISOString();
}
export const minutes = (n: number): number => n * 60_000;
export const hours = (n: number): number => n * 3_600_000;

export function consentRecord(overrides: Obj = {}): Obj {
	return {
		id: "consent-1",
		contact_id: CONTACT_ID,
		address: PHONE_A,
		channel: "sms",
		purpose: "service",
		status: "given",
		recorded_at: "2026-01-10T15:00:00.000Z",
		revoked_at: null,
		expires_at: null,
		...overrides,
	};
}

export function event(kind: string, at: string, extra: Obj = {}): Obj {
	return { kind, at, ...extra };
}

/** The key the specification asks for: one per (trigger, recipient, trigger instance). */
export function expectedKey(parts: {
	trigger_id: string;
	contact_id: string;
	subject_id: string;
	occurrence: string;
}): string {
	return `fu1:${stablePayloadHash({
		trigger_id: parts.trigger_id,
		contact_id: parts.contact_id,
		subject_id: parts.subject_id,
		occurrence: parts.occurrence,
	})}`;
}

export function historyRecord(overrides: Obj = {}): Obj {
	return {
		idempotency_key: "fu1:0000000000000000",
		trigger_id: "missed_call",
		contact_id: CONTACT_ID,
		subject_id: OTHER_SUBJECT_ID,
		address: PHONE_A,
		at: addMs(NOW, -hours(1)),
		status: "sent",
		purpose: "automation",
		...overrides,
	};
}

/**
 * A candidate that satisfies `triggerId` with the first owner's switch on, the right
 * consent, an approved template, its caps set (none for the owner alert), outside quiet
 * hours, nothing sent before. The owner alert's occurrence is its attempt number.
 */
export function happyInput(triggerId: string): Obj {
	const { trigger, owners } = owned(triggerId);
	const basis = basisOf(triggerId);
	const ownerInternal = basis === "owner_internal";
	const first = owners[0];
	if (first === undefined) throw new Error("no owner");
	const contactId = ownerInternal ? OWNER_CONTACT_ID : CONTACT_ID;
	const started = addMs(NOW, -hours(1));
	return {
		trigger_id: triggerId,
		switches: { [first.switch.key]: true },
		/* The owner alert needs no cap configured (coordinator's ruling 1); every other
		 * outbound trigger needs its per-trigger daily cap set by the owner. */
		settings: ownerInternal
			? {}
			: { caps: { [triggerId]: { per_trigger_per_day: 50 } } },
		candidate: {
			contact: {
				id: contactId,
				address: ownerInternal ? OWNER_PHONE : PHONE_A,
				channel: "sms",
				timezone: TZ,
				erased_at: null,
			},
			subject: {
				entity: trigger.entity,
				id: SUBJECT_ID,
				contact_id: ownerInternal ? null : contactId,
			},
			occurrence: ownerInternal ? "attempt_1" : "first",
			started_at: started,
			due_at: started,
			latest_at: null,
			message: {
				template_id: `tpl_${triggerId}`,
				template_approved: true,
				required_facts: [],
				facts: {},
				/* Required for a tier-4 send: the approval's payload covers it (ruling S4). */
				...(trigger.tier === 4 ? { template_version: "tv-1" } : {}),
			},
			offer_policy:
				trigger.tier === 4
					? { version_id: POLICY_VERSION, active: true }
					: null,
			run_approval:
				trigger.owner_approval === "each_run"
					? { trigger_id: triggerId, run_id: "run-1", state: "approved" }
					: null,
		},
		consents: ownerInternal
			? []
			: [consentRecord({ purpose: purposeFor(basis) })],
		events: [],
		history: [],
		business: {
			name: BUSINESS_NAME,
			timezone: TZ,
			quiet_hours: { ...QUIET },
			owner_alert_addresses: [OWNER_PHONE],
		},
		approval: null,
		now: NOW,
	};
}

export function clone<T>(value: T): T {
	return structuredClone(value);
}

/** Mutable access for tests that change one field of a cloned input. */
export function at(input: Obj, ...path: string[]): Obj {
	let node: Json = input;
	for (const key of path) {
		if (node === null || typeof node !== "object" || Array.isArray(node))
			throw new Error(`no object at ${path.join(".")}`);
		node = (node as Obj)[key] ?? null;
	}
	if (node === null || typeof node !== "object" || Array.isArray(node))
		throw new Error(`no object at ${path.join(".")}`);
	return node as Obj;
}

export function list(input: Obj, key: string): Json[] {
	const value = input[key];
	if (!Array.isArray(value)) throw new Error(`no list ${key}`);
	return value;
}

/**
 * What a tier-4 approval's payload hash covers (coordinator's ruling S4, 2026-11-16):
 * the message as given, the recipient's address and channel, the sender (the business's
 * name) and the template version.
 */
export function sendPayloadHash(input: Obj): string {
	const contact = at(input, "candidate", "contact");
	const message = at(input, "candidate", "message");
	return stablePayloadHash({
		message,
		to: { address: contact.address ?? null, channel: contact.channel ?? null },
		sender: at(input, "business").name ?? null,
		template_version: message.template_version ?? null,
	});
}

/** The approval that matches the happy input of a tier-4 trigger exactly. */
export function approvalFor(input: Obj, overrides: Obj = {}): Obj {
	const candidate = at(input, "candidate");
	const contact = at(input, "candidate", "contact");
	const subject = at(input, "candidate", "subject");
	return {
		id: "approval-1",
		kind: "tier4_send",
		state: "approved",
		idempotency_key: expectedKey({
			trigger_id: String(input.trigger_id),
			contact_id: String(contact.id),
			subject_id: String(subject.id),
			occurrence: String(candidate.occurrence),
		}),
		payload_hash: sendPayloadHash(input),
		policy_version_id: POLICY_VERSION,
		expires_at: addMs(NOW, hours(12)),
		...overrides,
	};
}

export function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const key of Reflect.ownKeys(value))
			deepFreeze((value as Record<PropertyKey, unknown>)[key]);
	}
	return value;
}

/** Deterministic pseudo-random source (mulberry32), as tests/unit/approvals uses. */
export function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

export function pick<T>(random: () => number, items: readonly T[]): T {
	const item = items[Math.floor(random() * items.length)];
	if (item === undefined) throw new Error("empty list");
	return item;
}

export const DECISION_KEYS: Readonly<Record<string, readonly string[]>> = {
	send: ["audit", "idempotency_key", "outcome"],
	defer: ["audit", "idempotency_key", "not_before", "outcome", "reason"],
	skip: ["audit", "idempotency_key", "outcome", "reason"],
	needs_approval: ["audit", "idempotency_key", "outcome", "payload_hash"],
};

export const AUDIT_KEYS = [
	"approval_id",
	"cap",
	"consent_record_id",
	"fact",
	"function_number",
	"missing_facts",
	"safety_path",
	"stop",
	"switch_key",
	"trigger_id",
	"unbounded",
];
