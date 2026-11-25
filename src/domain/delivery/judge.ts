/**
 * Whether one message may really go to one address now. Every fact is read at the moment of
 * sending; a fact that is missing holds or refuses, never allows (invariant 7).
 *
 * send: it goes. hold: not now; nothing is written and it is judged again on the next pass, until
 * it is too old to be considered at all. block: it never goes, and the row says why.
 */

/** Who may be sent anything (config/carrier_env.ts). */
export type AllowList =
	| { readonly kind: "nobody" }
	| { readonly kind: "everyone" }
	| { readonly kind: "only"; readonly addresses: readonly string[] };

export interface DeliveryFacts {
	/** The source's own switch. */
	readonly switch_on: boolean;
	readonly channel_configured: boolean;
	/** The contact is erased, or the address is gone or is not one. */
	readonly address: string | null;
	readonly allow_list: AllowList;
	readonly simulated: boolean;
	/** The source still wants it sent: approved and unchanged, still due, not acknowledged. */
	readonly wanted:
		| true
		| { readonly block: string }
		| { readonly hold: string };
	readonly opted_out: "no" | "yes" | "uncertain";
	readonly consent: boolean;
	/** Null when it cannot be told: no quiet hours set, no time zone. */
	readonly quiet: boolean | null;
	readonly sent_today: number;
	readonly sent_today_to_address: number;
	readonly daily_cap: number;
	readonly daily_cap_per_recipient: number;
	/** An email address that reported an earlier message as spam. */
	readonly complained: boolean;
	/** What does not bind this kind of message. Never the switch, the allow-list or the source. */
	readonly exempt: {
		readonly opt_out: boolean;
		readonly consent: boolean;
		readonly quiet: boolean;
		readonly caps: boolean;
	};
}

export type Verdict =
	| { readonly kind: "send" }
	| { readonly kind: "hold"; readonly reason: string }
	| { readonly kind: "block"; readonly reason: string };

const hold = (reason: string): Verdict => ({ kind: "hold", reason });
const block = (reason: string): Verdict => ({ kind: "block", reason });

export function allowed(list: AllowList, address: string): boolean {
	switch (list.kind) {
		case "everyone":
			return true;
		case "only":
			return list.addresses.includes(address.trim().toLowerCase());
		default:
			return false;
	}
}

export function judge(facts: DeliveryFacts): Verdict {
	const { exempt, wanted } = facts;
	if (facts.switch_on !== true) return hold("switch_off");
	if (facts.channel_configured !== true) return hold("channel_not_configured");
	if (facts.simulated !== false) return block("simulated");
	if (facts.address === null) return block("no_address");
	if (!allowed(facts.allow_list, facts.address)) return hold("not_allowed");
	if (wanted !== true)
		return "block" in wanted ? block(wanted.block) : hold(wanted.hold);
	if (!exempt.opt_out) {
		if (facts.opted_out === "yes") return block("opted_out");
		if (facts.opted_out !== "no") return hold("opt_out_uncertain");
	}
	if (facts.complained) return block("complained");
	if (!exempt.consent && facts.consent !== true) return hold("no_consent");
	if (!exempt.quiet && facts.quiet !== false)
		return hold(facts.quiet === null ? "quiet_hours_unset" : "quiet_hours");
	if (!exempt.caps) {
		// Compared so that a count that is not a number holds.
		if (!(facts.sent_today < facts.daily_cap)) return hold("daily_cap");
		if (!(facts.sent_today_to_address < facts.daily_cap_per_recipient))
			return hold("daily_cap_per_recipient");
	}
	return { kind: "send" };
}
