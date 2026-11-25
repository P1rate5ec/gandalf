/**
 * The colour grammar of the inspection UI, in one table:
 * - mint: the system acted, or something is complete or verified;
 * - copper: a person's decision or follow-up is waiting (open, pending approval,
 *   booked but not done);
 * - danger: urgent or failed, nothing else;
 * - neutral: everything else (most of every screen).
 * A value that is not listed is neutral: an unknown status never borrows a signal colour.
 */
export type Tone = "mint" | "copper" | "danger" | "neutral";

const TONES: Readonly<Record<string, Tone>> = {
	// tasks
	open: "copper",
	in_progress: "copper",
	done: "mint",
	// leads
	new: "copper",
	contacted: "copper",
	qualified: "copper",
	estimate_scheduled: "copper",
	quoted: "copper",
	won: "mint",
	// appointments
	booked: "copper",
	completed: "mint",
	no_show: "copper",
	// product requests and outbound messages
	pending_owner_approval: "copper",
	pending_approval: "copper",
	approved: "mint",
	fulfilled: "mint",
	sent: "mint",
	// messages to many people
	prepared: "copper",
	// the assistant
	waiting_approval: "copper",
	waiting_owner: "copper",
	// pending actions
	proposed: "copper",
	confirmed: "mint",
	failed: "danger",
	// negotiation decisions
	accept: "mint",
	counter: "mint",
	escalate: "copper",
	// tool invocations
	ok: "mint",
	error: "danger",
	// consent
	given: "mint",
	disclosed: "mint",
	granted: "mint",
	// call end reasons
	transferred: "mint",
	limit_reached: "copper",
	provider_failure: "danger",
	internal_failure: "danger",
	// the office
	accepted: "mint",
	awaiting_release: "copper",
	issued: "copper",
	part_paid: "copper",
	paid: "mint",
	expected: "copper",
	arrived: "mint",
	recorded: "copper",
	agreed: "mint",
	answered: "mint",
	// labels the pages add
	urgent: "danger",
	verified: "mint",
};

export function toneOf(value: string): Tone {
	return Object.hasOwn(TONES, value) ? (TONES[value] ?? "neutral") : "neutral";
}
