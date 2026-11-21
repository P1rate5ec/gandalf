import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	CHANNEL_ADDRESS_KIND,
	CLAIM_CHANNELS,
	claimEffectSchema,
	MAX_INBOUND_TEXT_CHARS,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	boundInboundText,
	normaliseAddress,
	normaliseInstant,
} from "../../../../src/domain/automations/engine/claim_normalise.js";
import {
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_A,
	OWNER_ALERT,
	OWNER_PHONE,
	ownerTasksOf,
	PHONE_A,
	PHONE_B,
	PHONE_C,
	planOf,
	referenceDecision,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	event,
	historyRecord,
	hours,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
} from "./fixtures.js";

/*
 * E-25: inputs are normalised first (phone numbers to E.164, emails to lower case,
 * instants to strict ISO, inbound text to a bounded string). An input that cannot be
 * normalised is not guessed at: nothing is sent and the reason is typed.
 *
 * Rulings (contract C1, C2), for the coordinator to confirm:
 *   - a phone must start with "+" (no country is ever guessed), be a valid number and
 *     carry no extension; white space and the usual separators are removed;
 *   - an email is trimmed and lower-cased whole (local part included);
 *   - the channel is matched exactly against CLAIM_CHANNELS; an unknown one is never
 *     read as sms;
 *   - an instant is ISO 8601 with a zone (the engine's parseInstant form) and leaves as
 *     Date#toISOString text;
 *   - inbound text longer than MAX_INBOUND_TEXT_CHARS (UTF-16 code units) reaches the
 *     engine as its first MAX_INBOUND_TEXT_CHARS characters and is never treated as
 *     ordinary (coordinator's ruling A on reading 8; the last block of this file).
 *
 * Wrong implementations these cases must kill: lower-cases or trims a phone number but
 * does not validate it; treats an unknown channel as sms; guesses a country for a
 * national number; compares the row's and the contact's addresses before normalising.
 */

const TRIGGER = "estimate_day_2_5_10";
const EMAIL_TRIGGER = "review_after_completion";

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function expectSkipped(claim: ClaimObj, reasons: readonly string[]): void {
	const result = plan(claim);
	expect(sendsOf(result)).toEqual([]);
	const only = dispositions(result);
	expect(only).toHaveLength(1);
	expect(only[0]?.kind).toBe("skip");
	expect(reasons).toContain((only[0] as { reason?: string }).reason);
	for (const effect of result.effects)
		expect(claimEffectSchema.safeParse(effect).success).toBe(true);
}

const GOOD_PHONES = [
	PHONE_A,
	"+1 (202) 555-0123",
	"+1 202.555.0123",
	"+1-202-555-0123",
	"  +12025550123  ",
	"+1 202 555 0123",
];
const BAD_PHONES: unknown[] = [
	"2025550123",
	"(202) 555-0123",
	"12025550123",
	"+1555",
	"+",
	"",
	"   ",
	"+1202555O123",
	"+1202555012a",
	"+120255501234567",
	"+12025550123 ext 5",
	"+12025550123,+12025550188",
	"tel:+12025550123",
	EMAIL_A,
	"STOP",
	null,
	undefined,
	12025550123,
	{},
];
const GOOD_EMAILS = [
	EMAIL_A,
	"Pat.Example@Example.COM",
	"  pat.example@example.com ",
	"PAT.EXAMPLE@EXAMPLE.COM",
];
const BAD_EMAILS: unknown[] = [
	"not-an-email",
	"pat.example",
	"@example.com",
	"pat@",
	"pat@@example.com",
	"pat example@example.com",
	"pat@example.com\nbcc: other@example.com",
	"pat@example.com,other@example.com",
	PHONE_A,
	"",
	null,
	undefined,
	5,
	{},
];
const UNKNOWN_CHANNELS: unknown[] = [
	"whatsapp",
	"SMS",
	"Sms",
	"sms ",
	"text",
	"voice",
	"mms",
	"Email",
	"",
	"__proto__",
	"constructor",
	"toString",
	"hasOwnProperty",
	null,
	undefined,
	0,
	{},
];

describe("E-25: the channel vocabulary is a closed set and its address rule is data", () => {
	it("every channel of the closed set names how its address is normalised", () => {
		expect([...CLAIM_CHANNELS].sort()).toEqual(["email", "sms"]);
		expect(Object.keys(CHANNEL_ADDRESS_KIND).sort()).toEqual(
			[...CLAIM_CHANNELS].sort(),
		);
		expect(CHANNEL_ADDRESS_KIND.sms).toBe("phone_e164");
		expect(CHANNEL_ADDRESS_KIND.email).toBe("email");
		expect(Object.isFrozen(CHANNEL_ADDRESS_KIND)).toBe(true);
	});
});

describe("E-25: normaliseAddress", () => {
	it.each(GOOD_PHONES)("a phone %j becomes E.164", (given) => {
		expect(normaliseAddress("sms", given)).toEqual({
			ok: true,
			address: PHONE_A,
			channel: "sms",
			kind: "phone_e164",
		});
	});

	/* Kills: lower-cases or trims a phone number but does not validate it; guesses a
	 * country; keeps an extension; reads an email as a phone. */
	it.each(BAD_PHONES)("a phone %j is not normalisable", (given) => {
		expect(normaliseAddress("sms", given)).toEqual({
			ok: false,
			reason: "address_not_normalisable",
		});
	});

	it.each(GOOD_EMAILS)("an email %j is trimmed and lower-cased", (given) => {
		expect(normaliseAddress("email", given)).toEqual({
			ok: true,
			address: EMAIL_A,
			channel: "email",
			kind: "email",
		});
	});

	it.each(BAD_EMAILS)("an email %j is not normalisable", (given) => {
		expect(normaliseAddress("email", given)).toEqual({
			ok: false,
			reason: "address_not_normalisable",
		});
	});

	/* Kills: treats an unknown channel as sms (or looks the channel up on a prototype). */
	it.each(UNKNOWN_CHANNELS)(
		"an unknown channel %j is refused, even with a valid number",
		(channel) => {
			expect(normaliseAddress(channel, PHONE_A)).toEqual({
				ok: false,
				reason: "channel_unknown",
			});
			expect(normaliseAddress(channel, EMAIL_A)).toEqual({
				ok: false,
				reason: "channel_unknown",
			});
		},
	);

	it("never throws on hostile values", () => {
		const getter = Object.defineProperty({}, "length", {
			get() {
				throw new Error("unreadable");
			},
		});
		for (const value of [
			getter,
			Symbol("x"),
			() => PHONE_A,
			10n,
			Number.NaN,
			[PHONE_A],
			["sms"],
		]) {
			expect(() => normaliseAddress("sms", value)).not.toThrow();
			expect(() => normaliseAddress(value, PHONE_A)).not.toThrow();
			expect(normaliseAddress("sms", value).ok).toBe(false);
			expect(normaliseAddress(value, PHONE_A).ok).toBe(false);
		}
	});
});

describe("E-25: normaliseInstant", () => {
	it.each([
		["2026-11-16T17:00:00.000Z", "2026-11-16T17:00:00.000Z"],
		["2026-11-16T17:00:00Z", "2026-11-16T17:00:00.000Z"],
		["2026-11-16T17:00Z", "2026-11-16T17:00:00.000Z"],
		["2026-11-16T12:00:00-05:00", "2026-11-16T17:00:00.000Z"],
		["2026-11-17T02:30:00.250+09:30", "2026-11-16T17:00:00.250Z"],
	])("%s becomes %s", (given, expected) => {
		expect(normaliseInstant(given)).toBe(expected);
	});

	it.each([
		"2026-11-16",
		"2026-11-16T17:00:00",
		"2026-11-16 17:00:00Z",
		"2026-02-30T10:00:00Z",
		"2026-11-16T25:00:00Z",
		"16/11/2026 17:00",
		"now",
		"",
		1_763_312_400_000,
		new Date(NOW),
		null,
		undefined,
		{},
	])("%j is not an instant", (given) => {
		expect(normaliseInstant(given)).toBeUndefined();
	});
});

describe("E-25: boundInboundText", () => {
	it("leaves text within the bound as it is and cuts longer text to its first characters", () => {
		expect(MAX_INBOUND_TEXT_CHARS).toBeGreaterThanOrEqual(1000);
		expect(MAX_INBOUND_TEXT_CHARS).toBeLessThanOrEqual(9000);
		expect(boundInboundText("")).toBe("");
		expect(boundInboundText("please call me back")).toBe("please call me back");
		const exact = "a".repeat(MAX_INBOUND_TEXT_CHARS);
		expect(boundInboundText(exact)).toBe(exact);
		const long = `${"word ".repeat(40_000)}tail`;
		const cut = boundInboundText(long);
		expect(cut).toHaveLength(MAX_INBOUND_TEXT_CHARS);
		expect(long.startsWith(cut)).toBe(true);
	});
});

describe("E-25 through the planner: the candidate's own address", () => {
	it.each(GOOD_PHONES)(
		"a number read as %j is sent to in E.164, whatever form the queue row holds",
		(given) => {
			const claim = claimFor(TRIGGER);
			at(claim.facts.candidate, "contact").address = given;
			for (const rowAddress of [given, PHONE_A, "+1 (202) 555 0123"]) {
				claim.row.address = rowAddress;
				const sends = sendsOf(plan(claim));
				expect(sends).toHaveLength(1);
				expect(sends[0]?.payload.to).toEqual({
					address: PHONE_A,
					channel: "sms",
				});
			}
		},
	);

	it.each(GOOD_EMAILS)(
		"an email read as %j is sent to in lower case",
		(given) => {
			const claim = claimFor(EMAIL_TRIGGER, { channel: "email" });
			at(claim.facts.candidate, "contact").address = given;
			claim.row.address = given;
			const sends = sendsOf(plan(claim));
			expect(sends).toHaveLength(1);
			expect(sends[0]?.payload.to).toEqual({
				address: EMAIL_A,
				channel: "email",
			});
		},
	);

	/* Kills: lower-cases a phone number but does not validate it (the engine itself
	 * accepts any non-empty address, so only the planner can refuse these). */
	it.each(BAD_PHONES.filter((p) => typeof p === "string"))(
		"a number read as %j is not sent to: address_not_normalisable",
		(given) => {
			const claim = claimFor(TRIGGER);
			at(claim.facts.candidate, "contact").address = given as string;
			claim.row.address = given as string;
			for (const record of claim.facts.consents as Obj[])
				record.address = given as string;
			/* An empty address is refused by the engine's own reading too. */
			expectSkipped(claim, ["address_not_normalisable", "row_invalid"]);
		},
	);

	it.each(BAD_EMAILS.filter((p) => typeof p === "string"))(
		"an email read as %j is not sent to: address_not_normalisable",
		(given) => {
			const claim = claimFor(EMAIL_TRIGGER, { channel: "email" });
			at(claim.facts.candidate, "contact").address = given as string;
			claim.row.address = given as string;
			for (const record of claim.facts.consents as Obj[])
				record.address = given as string;
			expectSkipped(claim, ["address_not_normalisable", "row_invalid"]);
		},
	);

	it("an email address on the sms channel, or a number on the email channel, is not sent to", () => {
		const sms = claimFor(TRIGGER);
		at(sms.facts.candidate, "contact").address = EMAIL_A;
		sms.row.address = EMAIL_A;
		expectSkipped(sms, ["address_not_normalisable"]);
		const email = claimFor(EMAIL_TRIGGER, { channel: "email" });
		at(email.facts.candidate, "contact").address = PHONE_A;
		email.row.address = PHONE_A;
		expectSkipped(email, ["address_not_normalisable"]);
	});

	/* Kills: treats an unknown channel as sms. */
	it.each(UNKNOWN_CHANNELS.filter((c) => typeof c === "string"))(
		"a candidate on the unknown channel %j is never sent, valid number or not",
		(channel) => {
			const claim = claimFor(TRIGGER);
			at(claim.facts.candidate, "contact").channel = channel as string;
			for (const record of claim.facts.consents as Obj[])
				record.channel = channel as string;
			expectSkipped(claim, ["channel_unknown", "channel_not_allowed"]);
		},
	);

	it("a queue row whose own address cannot be normalised is never sent from", () => {
		for (const rowAddress of ["2025550123", "+1202555O123", ""]) {
			const claim = claimFor(TRIGGER);
			claim.row.address = rowAddress;
			expectSkipped(claim, [
				"row_invalid",
				"address_changed",
				"address_not_normalisable",
			]);
		}
	});
});

describe("E-25 through the planner: addresses in the lists are compared in normal form", () => {
	it("a consent recorded under another spelling of the same number still covers the send", () => {
		const claim = claimFor(TRIGGER);
		for (const record of claim.facts.consents as Obj[])
			record.address = "+1 (202) 555-0123";
		expect(sendsOf(plan(claim))).toHaveLength(1);
	});

	it("a consent recorded under another spelling of the same email still covers the send", () => {
		const claim = claimFor(EMAIL_TRIGGER, { channel: "email" });
		for (const record of claim.facts.consents as Obj[])
			record.address = "Pat.Example@EXAMPLE.com";
		expect(sendsOf(plan(claim))).toHaveLength(1);
	});

	/* Kills: scopes or compares events by raw address text, so a STOP recorded with
	 * spaces in the number is another address's and the send goes. */
	it("a STOP recorded under another spelling of the contact's number, naming no contact, stops the send", () => {
		for (const spelled of [
			"+1 202-555-0123",
			"+1 (202) 555-0188",
			" +12025550188",
		]) {
			const claim = claimFor(TRIGGER);
			claim.facts.events.push(
				event("stop_keyword", addMs(NOW, -hours(30)), { address: spelled }),
			);
			expectSkipped(claim, ["opted_out"]);
		}
	});

	it("a bounce recorded under another spelling of the candidate's email makes it unusable", () => {
		const claim = claimFor(EMAIL_TRIGGER, { channel: "email" });
		claim.facts.events.push(
			event("invalid_number_or_bounce", addMs(NOW, -hours(30)), {
				address: "PAT.EXAMPLE@example.com",
			}),
		);
		expectSkipped(claim, ["address_unusable"]);
	});

	it("an earlier send to the same number under another spelling counts against the cross-function cap", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.history.push(
			historyRecord({
				idempotency_key: "fu1:00000000000000aa",
				trigger_id: "missed_call",
				contact_id: OTHER_CONTACT_ID,
				address: "+1 (202) 555-0123",
				at: addMs(NOW, -hours(2)),
				status: "sent",
			}),
		);
		expectSkipped(claim, ["cap_reached"]);
	});

	it("the owner's alert number is matched in normal form against the configured list", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.business.owner_alert_addresses = ["+1 (202) 555-0100"];
		const sends = sendsOf(plan(claim));
		expect(sends).toHaveLength(1);
		expect(sends[0]?.payload.to.address).toBe(OWNER_PHONE);
		/* And a number that is not on the list, however spelled, is still refused. */
		claim.facts.business.owner_alert_addresses = [PHONE_C, "+1 202 555 0188"];
		expectSkipped(claim, ["not_owner_address"]);
	});
});

describe("E-25 through the planner: instants and inbound text", () => {
	it("a claim instant and candidate instants given with an offset decide as the same instants in UTC", () => {
		const claim = claimFor(TRIGGER);
		claim.now = "2026-11-16T12:00:00-05:00";
		claim.facts.candidate.started_at = "2026-11-16T11:00:00-05:00";
		claim.facts.candidate.due_at = "2026-11-16T11:00:00-05:00";
		expect(sendsOf(plan(claim))).toHaveLength(1);
	});

	it("a deferral's not_before is strict ISO in UTC, whatever form the due time came in", () => {
		const claim = claimFor(TRIGGER);
		claim.facts.candidate.due_at = "2026-11-16T14:00:00-05:00";
		const only = dispositions(plan(claim));
		expect(only).toEqual([
			{
				kind: "reschedule",
				not_before: "2026-11-16T19:00:00.000Z",
				reason: "not_due",
			},
		]);
	});

	it.each([
		"yesterday",
		"2026-11-16",
		"2026-11-16T17:00:00",
		1_763_312_400_000,
		null,
	])("a claim instant %j that is not an instant sends nothing", (now) => {
		const claim = claimFor(TRIGGER);
		(claim as unknown as { now: unknown }).now = now;
		expectSkipped(claim, [
			"instant_not_normalisable",
			"invalid_now",
			"invalid_input",
		]);
	});

	it.each(["started_at", "due_at", "latest_at"])(
		"a candidate %s that is not an instant sends nothing",
		(name) => {
			for (const bad of ["tomorrow", "2026-11-16", 5, {}] as const) {
				const claim = claimFor(TRIGGER);
				(claim.facts.candidate as Record<string, unknown>)[name] = bad;
				expectSkipped(claim, ["instant_not_normalisable", "invalid_input"]);
			}
		},
	);

	it("inbound text that is not text is not guessed at: nothing is sent", () => {
		for (const text of [5, { toString: "STOP" }, ["STOP"]]) {
			const claim = claimFor(TRIGGER);
			const bad = event("inbound_message", addMs(NOW, -hours(30)), {
				address: PHONE_A,
			}) as Record<string, unknown>;
			bad.text = text;
			(claim.facts.events as unknown[]).push(bad);
			expectSkipped(claim, ["invalid_input"]);
		}
	});
});

/*
 * Ruling A (coordinator, on reading 8): inbound text longer than the bound fails closed.
 * The engine is still handed the bounded prefix (cost stays bounded), but for a customer
 * trigger an over-long text of an inbound kind among the contact's events is itself an
 * uncertain hold, decided by the planner from the length before the cut.
 *
 * Pinned here, and why:
 *   - the hold stands exactly where the engine's own uncertain hold stands in its order
 *     of checks: an engine skip up to and including opt_out_uncertain is kept, anything
 *     later (another skip, a send, a deferral, an approval request) becomes
 *     opt_out_uncertain with its one owner task. So a definite STOP inside the first
 *     MAX_INBOUND_TEXT_CHARS of an over-long text is `opted_out`: the stricter of the two
 *     wins, because an opt-out ends everything for good while a hold is the owner's to
 *     lift;
 *   - a STOP that lies beyond the bound is a hold, not an ordinary message;
 *   - it is lifted exactly as the engine's hold for an uncertain STOP is lifted: by a
 *     later opt-in for the message's address, or by the owner clearing that message by
 *     name (otherwise one long email would hold a customer for ever);
 *   - for the owner alert it changes nothing.
 *
 * Wrong implementations these cases must kill: cuts the text and treats the rest as
 * ordinary; holds on the length but lets it override a definite STOP; holds for another
 * contact's long message; lets a long message from a customer silence the owner alert.
 */
describe("E-25, ruling A: inbound text longer than the bound is an uncertain hold", () => {
	const EARLIER = addMs(NOW, -hours(30));
	const AT_BOUND = "a".repeat(MAX_INBOUND_TEXT_CHARS);
	const ONE_OVER = "a".repeat(MAX_INBOUND_TEXT_CHARS + 1);
	/** Ordinary words exactly up to the bound, then the keyword just beyond it. */
	const STOP_BEYOND = `${"word ".repeat(MAX_INBOUND_TEXT_CHARS / 5)}STOP`;

	function withText(
		text: string,
		extra: Obj = {},
		trigger = TRIGGER,
		kind = "inbound_message",
	): ClaimObj {
		const claim = claimFor(trigger);
		claim.facts.events.push(
			event(kind, EARLIER, { address: PHONE_A, text, ...extra }),
		);
		return claim;
	}

	function expectHeld(claim: ClaimObj): void {
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toEqual([
			{ kind: "skip", reason: "opt_out_uncertain" },
		]);
		const tasks = ownerTasksOf(result);
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({
			reason: "opt_out_uncertain",
			detail: "opt_out_uncertain",
		});
		expect(JSON.stringify(tasks).length).toBeLessThan(1000);
	}

	it("text exactly at the bound is ordinary: the message goes", () => {
		expect("word ".repeat(MAX_INBOUND_TEXT_CHARS / 5)).toHaveLength(
			MAX_INBOUND_TEXT_CHARS,
		);
		const result = plan(withText(AT_BOUND));
		expect(sendsOf(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([]);
	});

	it("one character over the bound is a hold, with its one owner task", () => {
		expectHeld(withText(ONE_OVER));
	});

	it.each(["inbound_message", "reply", "inbound_contact"])(
		"over-long text of the inbound kind %s is a hold",
		(kind) => {
			expectHeld(withText(ONE_OVER, {}, TRIGGER, kind));
		},
	);

	it("a STOP beyond the bound is a hold, not an ordinary message", () => {
		expect(STOP_BEYOND.slice(0, MAX_INBOUND_TEXT_CHARS)).not.toContain("STOP");
		expectHeld(withText(STOP_BEYOND));
		expectHeld(withText(`${ONE_OVER} STOP`));
		expectHeld(withText("thanks for the estimate ".repeat(20_000)));
	});

	it("a definite STOP within the bound of an over-long text is still opted_out: the stricter outcome wins", () => {
		for (const text of [
			`STOP${" ".repeat(200_000)}`,
			`unsubscribe${"\n".repeat(MAX_INBOUND_TEXT_CHARS)}`,
		]) {
			const result = plan(withText(text));
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "opted_out" },
			]);
			expect(ownerTasksOf(result)).toEqual([]);
		}
	});

	it("words that may be a STOP within the bound of an over-long text: one hold, one task", () => {
		expectHeld(withText(`can you stop by Friday?${" ".repeat(9000)}`));
	});

	it("the engine is handed the bounded prefix, never the whole text", () => {
		const long = withText(STOP_BEYOND);
		const prefix = withText(STOP_BEYOND.slice(0, MAX_INBOUND_TEXT_CHARS));
		const result = plan(long);
		expect(referenceDecision(prefix).outcome).toBe("send");
		expect(result.decision).toEqual(referenceDecision(prefix));
	});

	/*
	 * Nothing beyond the bound is read, whatever it is: a text that is white space up to
	 * the bound and the one word STOP after it would be a definite STOP read whole, and
	 * is a hold here (the owner's task, never an ordinary message and never a send). The
	 * engine's own decision, made on the prefix, shows that it never saw the word.
	 */
	it("a text that is only a STOP beyond the bound is a hold: what lies beyond the bound is never read", () => {
		const blank = " ".repeat(MAX_INBOUND_TEXT_CHARS);
		for (const text of [`${blank}STOP`, `${AT_BOUND} stop`]) {
			const claim = withText(text);
			expectHeld(claim);
			const decision = plan(claim).decision;
			expect(decision?.outcome).toBe("send");
			expect(decision).toEqual(
				referenceDecision(withText(text.slice(0, MAX_INBOUND_TEXT_CHARS))),
			);
		}
	});

	it("it holds for any of the contact's addresses, and not for another contact's long message", () => {
		expectHeld(withText(ONE_OVER, { address: PHONE_B }));
		expectHeld(withText(ONE_OVER, { address: "+1 (202) 555-0188" }));
		for (const extra of [
			{ address: PHONE_C },
			{ address: PHONE_C, contact_id: OTHER_CONTACT_ID },
		]) {
			const result = plan(withText(ONE_OVER, extra));
			expect(sendsOf(result)).toHaveLength(1);
			expect(ownerTasksOf(result)).toEqual([]);
		}
		/*
		 * Re-frozen 2026-11-21 (review round 3, rulings 1 and 2 b): { address: null,
		 * contact_id: OTHER_CONTACT_ID } was in the list above (sent, no task). With no
		 * address it cannot be shown to be the other contact's: it is unattributed, and an
		 * over-long inbound text is opt-out-relevant, so it holds with its own task.
		 */
		const unattributed = plan(
			withText(ONE_OVER, { address: null, contact_id: OTHER_CONTACT_ID }),
		);
		expect(sendsOf(unattributed)).toEqual([]);
		expect(dispositions(unattributed)).toEqual([
			{ kind: "skip", reason: "opt_out_uncertain" },
		]);
		expect(ownerTasksOf(unattributed).map((t) => t.reason)).toEqual([
			"opt_out_unattributed",
		]);
	});

	it("it stands where the engine's own hold stands: earlier skips are kept, everything later becomes the hold", () => {
		const off = withText(ONE_OVER);
		off.facts.switches = {};
		expect(dispositions(plan(off))).toEqual([
			{ kind: "skip", reason: "switch_off" },
		]);
		expect(ownerTasksOf(plan(off))).toEqual([]);

		const erased = withText(ONE_OVER);
		at(erased.facts.candidate, "contact").erased_at = NOW;
		expect(dispositions(plan(erased))).toEqual([
			{ kind: "skip", reason: "contact_erased" },
		]);

		const noConsent = withText(ONE_OVER);
		noConsent.facts.consents = [];
		expectHeld(noConsent);

		const bounced = withText(ONE_OVER);
		bounced.facts.events.push(
			event("invalid_number_or_bounce", EARLIER, { address: PHONE_A }),
		);
		expectHeld(bounced);

		const notDue = withText(ONE_OVER);
		notDue.facts.candidate.due_at = addMs(NOW, hours(2));
		expectHeld(notDue);

		const tier4 = withText(ONE_OVER, {}, "referral_after_job");
		expectHeld(tier4);
	});

	it("it is lifted for a message the owner cleared by name, and only for that message", () => {
		const cleared = withText(ONE_OVER, { id: "long-1" });
		cleared.facts.events.push(
			event("owner_cleared_opt_out", addMs(NOW, -hours(2)), {
				address: PHONE_A,
				clears_event_id: "long-1",
			}),
		);
		const result = plan(cleared);
		expect(sendsOf(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([]);

		const other = withText(ONE_OVER, { id: "long-1" });
		other.facts.events.push(
			event("owner_cleared_opt_out", addMs(NOW, -hours(2)), {
				address: PHONE_A,
				clears_event_id: "long-2",
			}),
		);
		expectHeld(other);

		const unnamed = withText(ONE_OVER);
		unnamed.facts.events.push(
			event("owner_cleared_opt_out", addMs(NOW, -hours(2)), {
				address: PHONE_A,
				clears_event_id: "long-1",
			}),
		);
		expectHeld(unnamed);
	});

	it("it is lifted, as the engine's hold is, by a later opt-in for the message's address, and by no other", () => {
		const optedIn = withText(ONE_OVER);
		optedIn.facts.events.push(
			event("opt_in", addMs(NOW, -hours(2)), { address: PHONE_A }),
		);
		expect(sendsOf(plan(optedIn))).toHaveLength(1);
		expect(ownerTasksOf(plan(optedIn))).toEqual([]);

		const before = withText(ONE_OVER);
		before.facts.events.push(
			event("opt_in", addMs(NOW, -hours(40)), { address: PHONE_A }),
		);
		expectHeld(before);

		const elsewhere = withText(ONE_OVER);
		elsewhere.facts.events.push(
			event("opt_in", addMs(NOW, -hours(2)), { address: PHONE_B }),
		);
		expectHeld(elsewhere);
	});

	it("for the owner alert it changes nothing: a long message never silences the alert", () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.events.push(
			event("inbound_message", EARLIER, { address: PHONE_A, text: ONE_OVER }),
			event("inbound_message", EARLIER, {
				address: OWNER_PHONE,
				text: STOP_BEYOND,
			}),
			event("reply", EARLIER, { text: `${ONE_OVER} STOP` }),
		);
		const result = plan(claim);
		expect(sendsOf(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([]);
	});

	it("text far beyond the bound is read without throwing", () => {
		const claim = withText("x".repeat(2_000_000));
		expect(() => plan(claim)).not.toThrow();
		expectHeld(claim);
	});
});
