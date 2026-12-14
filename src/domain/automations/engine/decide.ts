import {
	approvalExpiresAt,
	isApprovalExpired,
	MAX_CLOCK_SKEW_MS,
} from "../../approvals/states.js";
import type {
	ApprovalKind,
	ApprovalState,
} from "../../approvals/vocabularies.js";
import { stablePayloadHash } from "../../confirmation/hash.js";
import type { Trigger } from "../schema.js";
import {
	capsVerdict,
	effectiveCaps,
	type HistoryRow,
	parseHistory,
	parseHistoryRow,
} from "./caps.js";
import { checkConsent } from "./consent.js";
import { keyOf } from "./idempotency.js";
import {
	directReplyMs,
	nextAllowedMs,
	type QuietWindow,
	quietWindow,
	zoneFormat,
} from "./quiet_hours.js";
import {
	field,
	iso,
	isRecord,
	LAST_INSTANT,
	parseInstant,
	readList,
	safeId,
	text,
} from "./read.js";
import {
	consentVoidUntil,
	consoleOptedOutIn,
	type EngineEvent,
	firstStopMet,
	optedOutIn,
	parseEvent,
	parseEvents,
	uncertainIn,
	unusableIn,
} from "./stops.js";
import {
	isOutbound,
	isOwnerAlert,
	type TriggerInfo,
	triggerInfo,
	triggerRuns,
} from "./switches.js";

/*
 * The one decision function of the follow-up engine (spec section 3, E-01 to E-19): given
 * everything known about one candidate message, send, defer, skip (with a reason from a
 * closed list) or wait for the owner's approval. Pure: no database, no clock, no I/O,
 * nothing sent. Never throws: malformed input is a skip (when in doubt, nothing is sent).
 * The checks run in the order of SKIP_REASONS (decide.test.ts states it in full); the
 * first that applies decides. No message text, address, fact value or other personal
 * data enters a decision: the audit names ids, keys and the names of things only.
 *
 * The owner alert (the only outbound trigger whose function sends only to the owner,
 * coordinator's rulings 1 and A1 to A4) is the one exception to "less is safer": no
 * daily cap, quiet hour, business name, customer-side opt-out or missing fact holds it,
 * and it reads only what it needs, so garbage elsewhere cannot silence it. It is bounded
 * instead by its switch, the owner-address allowlist, an approved template, its stop on
 * the owner's acknowledgment of this emergency, the owner's console opt-out, and its
 * attempt limit per emergency.
 */

export const OUTCOMES = Object.freeze([
	"send",
	"defer",
	"skip",
	"needs_approval",
] as const);
export const DEFER_REASONS = Object.freeze(["not_due", "quiet_hours"] as const);
export const SKIP_REASONS = Object.freeze([
	"invalid_input",
	"invalid_now",
	"unknown_trigger",
	"not_outbound",
	"switch_off",
	"channel_not_allowed",
	"invalid_timezone",
	"invalid_quiet_hours",
	"subject_mismatch",
	"contact_erased",
	"opted_out",
	"opt_out_uncertain",
	"address_unusable",
	"not_owner_address",
	"not_record_contact",
	"no_consent",
	"stopped",
	"already_sent",
	"max_sends_reached",
	"attempt_limit_reached",
	"cap_not_set",
	"cap_reached",
	"template_not_approved",
	"run_not_approved",
	"missing_fact",
	"business_name_not_set",
	"no_active_policy",
	"recipient_timezone_unknown",
	"quiet_hours_not_set",
	"no_send_window",
	"window_passed",
] as const);

export type DeferReason = (typeof DEFER_REASONS)[number];
export type SkipReason = (typeof SKIP_REASONS)[number];

export interface Audit {
	trigger_id: string | null;
	function_number: number | null;
	switch_key: string | null;
	safety_path: string | null;
	consent_record_id: string | null;
	approval_id: string | null;
	stop: string | null;
	cap: string | null;
	fact: string | null;
	/** The owner alert's required facts that were missing or blank (ruling A2); else []. */
	missing_facts: string[];
	/**
	 * Ruling N4: the owner alert was decided without a readable events or history list
	 * (absent or null, read as empty), so nothing bounded its stops or attempts. Else false.
	 */
	unbounded: boolean;
}

export type Decision =
	| { outcome: "send"; idempotency_key: string; audit: Audit }
	| {
			outcome: "defer";
			reason: DeferReason;
			not_before: string;
			idempotency_key: string;
			audit: Audit;
	  }
	| {
			outcome: "skip";
			reason: SkipReason;
			idempotency_key: string | null;
			audit: Audit;
	  }
	| {
			outcome: "needs_approval";
			idempotency_key: string;
			payload_hash: string;
			audit: Audit;
	  };

/** Contact channel to the registry channel it uses. Texts and emails only (E-09). */
const CHANNELS: Readonly<Record<string, "text" | "email">> = Object.freeze(
	Object.assign(Object.create(null), { sms: "text", email: "email" }),
);
const TIER4_KIND: ApprovalKind = "tier4_send";
const APPROVED: ApprovalState = "approved";
/** Fact names are names, never values (they are written to the audit). */
const FACT_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_COPY_DEPTH = 32;
const MAX_COPY_NODES = 100_000;

interface Candidate {
	contact: {
		id: string;
		address: string;
		channel: string;
		timezone: string | null;
		erased: boolean;
	};
	subject: { entity: string; id: string; contact_id: string | null };
	occurrence: string;
	started_at: number;
	due_at: number;
	latest_at: number | null;
	message: {
		template_approved: boolean;
		required_facts: string[];
		facts: Record<string, unknown>;
		/** A plain copy of the whole message (customer triggers; null for the owner alert). */
		copy: unknown;
		template_version: string | null;
	};
	offer_policy: unknown;
	run_approval: unknown;
	/** D-165: the owner asked to approve each send of this candidate (never loosens a trigger). */
	owner_approval: boolean;
}

interface Parsed {
	candidate: Candidate;
	consents: unknown[];
	events: EngineEvent[];
	history: HistoryRow[];
	business: {
		name: string | null;
		timezone: string | null;
		quiet_hours: unknown;
		owner_alert_addresses: string[];
	};
	settings: object | undefined;
	approval: unknown;
	/** The owner alert read an absent or null events or history list as empty. */
	unbounded: boolean;
}

/** Thrown when a part of the input is malformed; becomes invalid_input. */
class Malformed extends Error {}

function blankAudit(): Audit {
	return {
		trigger_id: null,
		function_number: null,
		switch_key: null,
		safety_path: null,
		consent_record_id: null,
		approval_id: null,
		stop: null,
		cap: null,
		fact: null,
		missing_facts: [],
		unbounded: false,
	};
}

/** A copy of the audit for one decision (its list copied too). */
function snapshot(
	audit: Audit,
	extra: Partial<Pick<Audit, "stop" | "cap" | "fact">> = {},
): Audit {
	return { ...audit, ...extra, missing_facts: [...audit.missing_facts] };
}

function skip(
	reason: SkipReason,
	key: string | null,
	audit: Audit,
	extra: Partial<Pick<Audit, "stop" | "cap" | "fact">> = {},
): Decision {
	return {
		outcome: "skip",
		reason,
		idempotency_key: key,
		audit: snapshot(audit, extra),
	};
}

export function decide(input: unknown): Decision {
	const audit = blankAudit();
	try {
		return evaluate(input, audit);
	} catch {
		return skip("invalid_input", null, audit);
	}
}

function evaluate(input: unknown, audit: Audit): Decision {
	if (!isRecord(input)) return skip("invalid_input", null, audit);
	const now = parseInstant(field(input, "now"));
	if (now === undefined) return skip("invalid_now", null, audit);
	const info = triggerInfo(field(input, "trigger_id"));
	if (info === undefined) return skip("unknown_trigger", null, audit);
	audit.trigger_id = info.id;
	if (!isOutbound(info.trigger)) return skip("not_outbound", null, audit);
	const run = triggerRuns(info.id, field(input, "switches"));
	if (!run.runs) return skip("switch_off", null, audit);
	audit.function_number = run.function_number;
	audit.switch_key = run.switch_key;
	audit.safety_path = run.safety_path;
	/* A malformed part throws; decide() turns that into invalid_input. */
	const ownerAlert = isOwnerAlert(info.id);
	const parsed = ownerAlert
		? parseOwnerAlert(input, now)
		: parseCustomer(input, now, info.trigger);
	audit.unbounded = parsed.unbounded;
	return decideParsed(
		info,
		ownerAlert,
		run.function_number,
		parsed,
		now,
		audit,
	);
}

function idempotencyKeyOf(info: TriggerInfo, c: Candidate): string {
	return keyOf({
		trigger_id: info.id,
		contact_id: c.contact.id,
		subject_id: c.subject.id,
		occurrence: c.occurrence,
	});
}

function decideParsed(
	info: TriggerInfo,
	ownerAlert: boolean,
	functionNumber: number | null,
	input: Parsed,
	now: number,
	audit: Audit,
): Decision {
	const { trigger } = info;
	const { candidate: c, business, events } = input;
	const { contact, subject } = c;
	const key = idempotencyKeyOf(info, c);
	const no = (
		reason: SkipReason,
		extra: Partial<Pick<Audit, "stop" | "cap" | "fact">> = {},
	) => skip(reason, key, audit, extra);

	/* E-09: texts and emails only, where the deciding function's registry entry allows. */
	const fn = info.owners.find((f) => f.number === functionNumber);
	const channel = Object.hasOwn(CHANNELS, contact.channel)
		? CHANNELS[contact.channel]
		: undefined;
	if (
		fn === undefined ||
		channel === undefined ||
		!fn.channels.includes(channel)
	)
		return no("channel_not_allowed");

	/* E-19, invariant 11: zones and quiet hours, read only by triggers that use them. */
	const readsLocalTime =
		!ownerAlert && trigger.caps.quiet_hours !== "not_applicable";
	let quiet: QuietWindow | null = null;
	if (readsLocalTime) {
		if (
			business.timezone === null ||
			zoneFormat(business.timezone) === undefined ||
			(contact.timezone !== null && zoneFormat(contact.timezone) === undefined)
		)
			return no("invalid_timezone");
		if (business.quiet_hours !== null && business.quiet_hours !== undefined) {
			const window = quietWindow(business.quiet_hours);
			if (window === undefined) return no("invalid_quiet_hours");
			quiet = window;
		}
	}

	if (
		subject.entity !== trigger.entity &&
		trigger.also_entities?.includes(subject.entity) !== true
	)
		return no("subject_mismatch");

	/* The owner's own alert answers only to events about the owner's own address. */
	const own = ownerAlert
		? events.filter((e) => e.address === contact.address)
		: events;
	if (contact.erased || own.some((e) => e.kind === "contact_deleted"))
		return no("contact_erased");
	if (
		ownerAlert
			? consoleOptedOutIn(contact.address, own, now)
			: optedOutIn(events, now)
	)
		return no("opted_out");
	if (!ownerAlert && uncertainIn(events, now)) return no("opt_out_uncertain");
	if (unusableIn(contact.address, own)) return no("address_unusable");

	/* E-04, E-08: the recipient is the record's contact, or an allowlisted owner address. */
	if (ownerAlert) {
		if (!business.owner_alert_addresses.includes(contact.address))
			return no("not_owner_address");
	} else {
		/* Ruling S8: only a marketing run the owner approves per run may name no contact. */
		const campaign =
			trigger.owner_approval === "each_run" &&
			info.basis === "marketing" &&
			subject.contact_id === null;
		if (subject.contact_id !== contact.id && !campaign)
			return no("not_record_contact");
		const voidUntil = consentVoidUntil(events, now);
		const consent = checkConsent({
			basis: info.basis,
			contact_id: contact.id,
			address: contact.address,
			channel: contact.channel,
			records: input.consents,
			now: iso(now),
			...(voidUntil === undefined ? {} : { recorded_after: iso(voidUntil) }),
		});
		if (!consent.satisfied) return no("no_consent");
		audit.consent_record_id = consent.record_id;
	}

	/* Registry stops, E-07 exactly once, E-08 and E-13 caps. */
	const stop = firstStopMet(info.id, subject.id, c.started_at, events);
	if (stop !== null) return no("stopped", { stop });

	if (input.history.some((row) => row.idempotency_key === key))
		return no("already_sent");

	const caps = effectiveCaps(info.id, input.settings ?? {});
	if (caps === null) return no("cap_not_set", { cap: "max_sends_per_trigger" });
	const verdict = capsVerdict(
		info,
		caps,
		{
			contact_id: contact.id,
			subject_id: subject.id,
			address: contact.address,
			now,
		},
		input.history,
	);
	if (!verdict.ok) return no(verdict.reason, { cap: verdict.cap });

	/* E-05 approvals, E-03 facts, E-16 sender name, E-06 policy. */
	if (!c.message.template_approved) return no("template_not_approved");
	if (
		trigger.owner_approval === "each_run" &&
		!runApproved(c.run_approval, info.id)
	)
		return no("run_not_approved");
	const missing = [
		...new Set(
			c.message.required_facts.filter(
				(name) => !factPresent(c.message.facts, name),
			),
		),
	];
	if (ownerAlert) audit.missing_facts = missing;
	else if (missing[0] !== undefined)
		return no("missing_fact", { fact: missing[0] });
	if (!ownerAlert && (business.name === null || business.name.trim() === ""))
		return no("business_name_not_set");
	const perSend = needsPerSendApproval(trigger) || c.owner_approval;
	const policyVersion = perSend ? activePolicyVersion(c.offer_policy) : null;
	if (perSend && policyVersion === null) return no("no_active_policy");

	/* E-19 timing, then E-06's per-send approval: deferred first, asked only when it could go. */
	if (readsLocalTime) {
		if (info.basis === "marketing" && contact.timezone === null)
			return no("recipient_timezone_unknown");
		if (quiet === null) return no("quiet_hours_not_set");
	}
	if (c.latest_at !== null && now > c.latest_at) return no("window_passed");

	const timing = timingOf(trigger, c, input, quiet, now);
	if (timing.kind === "skip") return no(timing.reason);
	if (timing.kind === "defer")
		return {
			outcome: "defer",
			reason: timing.reason,
			not_before: iso(timing.at),
			idempotency_key: key,
			audit: snapshot(audit),
		};

	if (perSend && policyVersion !== null) {
		/* Ruling S4: the approval covers the message, its recipient, sender and version. */
		const payload_hash = stablePayloadHash({
			message: c.message.copy,
			to: { address: contact.address, channel: contact.channel },
			sender: business.name,
			template_version: c.message.template_version,
		});
		const approvalId = approvedSend(
			input.approval,
			key,
			payload_hash,
			policyVersion,
			now,
		);
		if (approvalId === null)
			return {
				outcome: "needs_approval",
				idempotency_key: key,
				payload_hash,
				audit: snapshot(audit),
			};
		audit.approval_id = approvalId;
	}
	return { outcome: "send", idempotency_key: key, audit: snapshot(audit) };
}

type Timing =
	| { kind: "now" }
	| { kind: "defer"; reason: DeferReason; at: number }
	| { kind: "skip"; reason: "no_send_window" | "window_passed" };

/**
 * When the message may go: at its due time, moved out of the recipient's quiet hours
 * (the recipient's zone, else the business's). 16's direct first reply within the
 * configured minutes of the contact's own message goes at once.
 */
function timingOf(
	trigger: Trigger,
	c: Candidate,
	input: Parsed,
	quiet: QuietWindow | null,
	now: number,
): Timing {
	const due = c.due_at <= now;
	let at = due ? now : c.due_at;
	const exception =
		trigger.caps.quiet_hours === "recipient_local_except_direct_reply" &&
		due &&
		directReplyMs(
			c.started_at,
			now,
			input.settings === undefined
				? undefined
				: field(input.settings, "first_reply_window_minutes"),
		);
	if (quiet !== null && !exception) {
		const zoneName = c.contact.timezone ?? input.business.timezone;
		const zone = zoneName === null ? undefined : zoneFormat(zoneName);
		if (zone === undefined) return { kind: "skip", reason: "no_send_window" };
		const next = nextAllowedMs(at, zone, quiet);
		if (next === null) return { kind: "skip", reason: "no_send_window" };
		at = next;
	}
	/* A time the engine could not read back is no time to send at. */
	if (at > LAST_INSTANT) return { kind: "skip", reason: "no_send_window" };
	if (c.latest_at !== null && at > c.latest_at)
		return { kind: "skip", reason: "window_passed" };
	if (at > now)
		return { kind: "defer", reason: due ? "quiet_hours" : "not_due", at };
	return { kind: "now" };
}

/** Tier 4: anything that offers or states money waits for the owner per send (E-06). */
function needsPerSendApproval(trigger: Trigger): boolean {
	return (
		trigger.tier === 4 ||
		trigger.offer !== "none" ||
		trigger.states_money === "beyond_approved_quote" ||
		trigger.owner_approval === "each_send"
	);
}

function activePolicyVersion(policy: unknown): string | null {
	if (!isRecord(policy)) return null;
	const version = text(field(policy, "version_id"));
	return version !== undefined && field(policy, "active") === true
		? version
		: null;
}

function runApproved(runApproval: unknown, triggerId: string): boolean {
	return (
		isRecord(runApproval) &&
		field(runApproval, "trigger_id") === triggerId &&
		text(field(runApproval, "run_id")) !== undefined &&
		field(runApproval, "state") === APPROVED
	);
}

function factPresent(facts: Record<string, unknown>, name: string): boolean {
	if (!Object.hasOwn(facts, name)) return false;
	const value = facts[name];
	return typeof value === "string" && value.trim() !== "";
}

/**
 * The approval's id when it approves exactly this send: a tier-4 send approval in state
 * approved, with a safe id (ruling R1), for this key, this payload and this policy
 * version, not expired and not expiring later than one issued now could.
 */
function approvedSend(
	approval: unknown,
	key: string,
	payloadHash: string,
	policyVersion: string,
	now: number,
): string | null {
	if (!isRecord(approval)) return null;
	const id = safeId(field(approval, "id"));
	const expires = parseInstant(field(approval, "expires_at"));
	if (
		id === undefined ||
		expires === undefined ||
		field(approval, "kind") !== TIER4_KIND ||
		field(approval, "state") !== APPROVED ||
		field(approval, "idempotency_key") !== key ||
		field(approval, "payload_hash") !== payloadHash ||
		field(approval, "policy_version_id") !== policyVersion
	)
		return null;
	const latestPossible =
		approvalExpiresAt(TIER4_KIND, new Date(now)).getTime() + MAX_CLOCK_SKEW_MS;
	if (isApprovalExpired(new Date(expires), new Date(now))) return null;
	return expires <= latestPossible ? id : null;
}

/* ---------------------------------------------------------------------------------
 * Parsing: every part read once, as plain data; anything malformed throws Malformed.
 * ------------------------------------------------------------------------------- */

function need<T>(value: T | undefined): T {
	if (value === undefined) throw new Malformed("malformed input");
	return value;
}

function recordAt(parent: object, key: string): object {
	const value = field(parent, key);
	if (!isRecord(value)) throw new Malformed(key);
	return value;
}

/** Any string, the empty one included (its value is checked later). */
function stringAt(parent: object, key: string): string {
	const value = field(parent, key);
	if (typeof value !== "string") throw new Malformed(key);
	return value;
}

function stringOrNull(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value === "string") return value;
	throw new Malformed("not text");
}

function instantOrNull(value: unknown): number | null {
	if (value === undefined || value === null) return null;
	return need(parseInstant(value));
}

function strings(value: unknown, check: (s: string) => boolean): string[] {
	const items = need(readList(value));
	return items.map((item) => {
		if (typeof item !== "string" || !check(item)) throw new Malformed("list");
		return item;
	});
}

/** A list that may be absent (or null) for the owner alert: then empty, and unbounded. */
function optionalList(value: unknown): { items: unknown[]; given: boolean } {
	if (value === undefined || value === null) return { items: [], given: false };
	return { items: need(readList(value)), given: true };
}

/** A plain-data copy (strings, finite numbers, booleans, null, arrays, plain objects). */
function plainCopy(
	value: unknown,
	budget: { nodes: number },
	depth = 0,
): unknown {
	budget.nodes--;
	if (budget.nodes < 0 || depth > MAX_COPY_DEPTH) throw new Malformed("size");
	if (
		value === null ||
		value === undefined ||
		typeof value === "string" ||
		typeof value === "boolean"
	)
		return value;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new Malformed("number");
		return value;
	}
	const items = readList(value);
	if (items !== undefined)
		return items.map((item) => plainCopy(item, budget, depth + 1));
	if (!isRecord(value)) throw new Malformed("not plain data");
	const copy: Record<string, unknown> = Object.create(null);
	for (const key of Object.keys(value))
		copy[key] = plainCopy(field(value, key), budget, depth + 1);
	return copy;
}

/**
 * The candidate. The owner alert reads only its core (ruling A1): no contact timezone,
 * no subject contact, no offer policy or run approval, and of the message only its
 * template id, approval, required facts and facts.
 */
function parseCandidate(
	raw: object,
	now: number,
	ownerAlert: boolean,
	trigger: Trigger,
): Candidate {
	const contact = recordAt(raw, "contact");
	const subject = recordAt(raw, "subject");
	const message = recordAt(raw, "message");
	const started_at = need(parseInstant(field(raw, "started_at")));
	if (started_at > now) throw new Malformed("future start");
	/* Any recorded erasure, whatever its value, is an erasure. */
	const erasedAt = field(contact, "erased_at");
	return {
		contact: {
			id: need(text(field(contact, "id"))),
			address: need(text(field(contact, "address"))),
			channel: stringAt(contact, "channel"),
			timezone: ownerAlert ? null : stringOrNull(field(contact, "timezone")),
			erased: erasedAt !== undefined && erasedAt !== null,
		},
		subject: {
			entity: stringAt(subject, "entity"),
			id: need(text(field(subject, "id"))),
			contact_id: ownerAlert
				? null
				: stringOrNull(field(subject, "contact_id")),
		},
		occurrence: need(text(field(raw, "occurrence"))),
		started_at,
		due_at: need(parseInstant(field(raw, "due_at"))),
		latest_at: instantOrNull(field(raw, "latest_at")),
		message: ownerAlert
			? parseOwnerMessage(message)
			: parseCustomerMessage(message, trigger, ownerApprovalOf(raw)),
		offer_policy: ownerAlert ? null : field(raw, "offer_policy"),
		run_approval: ownerAlert ? null : field(raw, "run_approval"),
		owner_approval: ownerAlert ? false : ownerApprovalOf(raw),
	};
}

/** D-165: absent or null is no per-send ask; "each_send" asks; anything else is malformed. */
function ownerApprovalOf(raw: object): boolean {
	const value = field(raw, "owner_approval");
	if (value === undefined || value === null) return false;
	if (value === "each_send") return true;
	throw new Malformed("owner_approval");
}

function parseOwnerMessage(message: object): Candidate["message"] {
	need(text(field(message, "template_id")));
	const facts = plainCopy(recordAt(message, "facts"), {
		nodes: MAX_COPY_NODES,
	}) as Record<string, unknown>;
	return {
		template_approved: field(message, "template_approved") === true,
		required_facts: strings(field(message, "required_facts"), (s) =>
			FACT_NAME.test(s),
		),
		facts,
		copy: null,
		template_version: null,
	};
}

function parseCustomerMessage(
	message: object,
	trigger: Trigger,
	eachSend = false,
): Candidate["message"] {
	const copy = plainCopy(message, { nodes: MAX_COPY_NODES }) as Record<
		string,
		unknown
	>;
	const facts = copy.facts;
	if (!isRecord(facts)) throw new Malformed("facts");
	need(text(copy.template_id));
	/* Ruling S4: a per-send approval covers the template version, so one must be given. */
	const version = copy.template_version;
	if (
		(needsPerSendApproval(trigger) || eachSend) &&
		text(version) === undefined
	)
		throw new Malformed("template version");
	return {
		template_approved: copy.template_approved === true,
		required_facts: strings(copy.required_facts, (s) => FACT_NAME.test(s)),
		facts: facts as Record<string, unknown>,
		copy,
		template_version: typeof version === "string" ? version : null,
	};
}

/** Customer triggers: every part strict; anything malformed is invalid_input. */
function parseCustomer(input: object, now: number, trigger: Trigger): Parsed {
	const candidate = parseCandidate(
		recordAt(input, "candidate"),
		now,
		false,
		trigger,
	);
	const business = recordAt(input, "business");
	const timezone = field(business, "timezone");
	if (typeof timezone !== "string") throw new Malformed("business timezone");
	const addresses = field(business, "owner_alert_addresses");
	const settings = field(input, "settings");
	if (settings !== undefined && settings !== null && !isRecord(settings))
		throw new Malformed("settings");
	return {
		candidate,
		consents: need(readList(field(input, "consents"))),
		events: need(parseEvents(field(input, "events"))),
		history: need(parseHistory(field(input, "history"))),
		business: {
			name: stringOrNull(field(business, "name")),
			timezone,
			quiet_hours: field(business, "quiet_hours"),
			owner_alert_addresses:
				addresses === undefined ? [] : strings(addresses, () => true),
		},
		settings: settings === null ? undefined : (settings as object | undefined),
		approval: field(input, "approval"),
		unbounded: false,
	};
}

/**
 * The owner alert (ruling A1): the candidate's core, the owner addresses, the events
 * naming its own address or its subject, and the history rows of the owner alert for its
 * subject or with its key. Those are read strictly; everything else is never read.
 */
function parseOwnerAlert(input: object, now: number): Parsed {
	const info = need(triggerInfo("owner_alert"));
	const candidate = parseCandidate(
		recordAt(input, "candidate"),
		now,
		true,
		info.trigger,
	);
	const { address } = candidate.contact;
	const subjectId = candidate.subject.id;
	const key = idempotencyKeyOf(info, candidate);
	const business = recordAt(input, "business");
	const addresses = field(business, "owner_alert_addresses");

	/*
	 * Ruling N3: an event carrying the owner's own address is read strictly (a malformed
	 * one might have been a console opt-out); one naming only this emergency counts when
	 * well formed (an acknowledgement stops the retries) and is ignored otherwise.
	 */
	const rawEvents = optionalList(field(input, "events"));
	const events: EngineEvent[] = [];
	for (const item of rawEvents.items) {
		if (!isRecord(item)) continue;
		if (field(item, "address") === address) {
			events.push(need(parseEvent(item)));
			continue;
		}
		if (field(item, "subject_id") !== subjectId) continue;
		const parsed = wellFormedEvent(item);
		if (parsed !== undefined) events.push(parsed);
	}
	const rawHistory = optionalList(field(input, "history"));
	const history: HistoryRow[] = [];
	for (const item of rawHistory.items) {
		if (!isRecord(item)) continue;
		const sameEmergency =
			field(item, "trigger_id") === info.id &&
			field(item, "subject_id") === subjectId;
		if (!sameEmergency && field(item, "idempotency_key") !== key) continue;
		history.push(need(parseHistoryRow(item)));
	}
	return {
		candidate,
		consents: [],
		events,
		history,
		business: {
			name: null,
			timezone: null,
			quiet_hours: undefined,
			owner_alert_addresses:
				addresses === undefined ? [] : strings(addresses, () => true),
		},
		settings: undefined,
		approval: undefined,
		unbounded: !rawEvents.given || !rawHistory.given,
	};
}

/** The event when it is well formed; undefined when it is not, or cannot be read. */
function wellFormedEvent(item: object): EngineEvent | undefined {
	try {
		return parseEvent(item);
	} catch {
		return undefined;
	}
}
