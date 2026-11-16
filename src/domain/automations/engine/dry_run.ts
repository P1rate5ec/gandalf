import {
	maskEmailField,
	maskPhoneField,
} from "../../safety/mask_contact_data.js";
import { type Decision, decide, type OUTCOMES } from "./decide.js";
import { field, fieldOf, MAX_LIST_ITEMS } from "./read.js";

/*
 * The dry run (spec E-12, E-02, E-11): what would be sent to whom and why, and why each
 * other candidate is skipped, for exactly the candidates given. One entry per input, in
 * order, each exactly what decide() says for it. The recipient is masked with the
 * contact-data masking; no address, message text or fact value is in the report.
 */

type Outcome = (typeof OUTCOMES)[number];
type Counts = Record<Outcome, number>;

export interface DryRunEntry {
	index: number;
	outcome: Outcome;
	reason: string | null;
	trigger_id: string | null;
	function_number: number | null;
	switch_key: string | null;
	consent_record_id: string | null;
	recipient: string | null;
	channel: "sms" | "email" | null;
	not_before: string | null;
	idempotency_key: string | null;
}

export interface DryRunReport {
	entries: DryRunEntry[];
	totals: Counts;
	by_trigger: Array<{ trigger_id: string } & Counts>;
}

const zero = (): Counts => ({ send: 0, defer: 0, skip: 0, needs_approval: 0 });

/** The candidates of a real array, each read as data (an unreadable one is undefined). */
function candidatesOf(inputs: unknown): unknown[] {
	try {
		if (
			!Array.isArray(inputs) ||
			Object.getPrototypeOf(inputs) !== Array.prototype
		)
			return [];
		const length = field(inputs, "length");
		if (typeof length !== "number" || length > MAX_LIST_ITEMS) return [];
		return Array.from({ length }, (_, index) => {
			try {
				return field(inputs, String(index));
			} catch {
				return undefined;
			}
		});
	} catch {
		return [];
	}
}

/** The masked recipient and channel of a candidate, or nulls. */
function recipientOf(
	input: unknown,
): Pick<DryRunEntry, "recipient" | "channel"> {
	try {
		const contact = fieldOf(fieldOf(input, "candidate"), "contact");
		const address = fieldOf(contact, "address");
		const kind = fieldOf(contact, "channel");
		const channel = kind === "sms" || kind === "email" ? kind : null;
		const usable = typeof address === "string" && address !== "";
		const recipient =
			!usable || channel === null
				? null
				: channel === "sms"
					? maskPhoneField(address)
					: maskEmailField(address);
		return { recipient, channel };
	} catch {
		return { recipient: null, channel: null };
	}
}

function entryOf(input: unknown, index: number): DryRunEntry {
	const decision: Decision = decide(input);
	return {
		index,
		outcome: decision.outcome,
		reason: "reason" in decision ? decision.reason : null,
		trigger_id: decision.audit.trigger_id,
		function_number: decision.audit.function_number,
		switch_key: decision.audit.switch_key,
		consent_record_id: decision.audit.consent_record_id,
		...recipientOf(input),
		not_before: decision.outcome === "defer" ? decision.not_before : null,
		idempotency_key: decision.idempotency_key,
	};
}

export function dryRun(inputs: unknown): DryRunReport {
	const entries = candidatesOf(inputs).map(entryOf);
	const totals = zero();
	const byTrigger = new Map<string, Counts>();
	for (const entry of entries) {
		totals[entry.outcome]++;
		if (entry.trigger_id === null) continue;
		const counts = byTrigger.get(entry.trigger_id) ?? zero();
		counts[entry.outcome]++;
		byTrigger.set(entry.trigger_id, counts);
	}
	const by_trigger = [...byTrigger.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([trigger_id, counts]) => ({ trigger_id, ...counts }));
	return { entries, totals, by_trigger };
}
