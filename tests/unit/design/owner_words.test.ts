import { describe, expect, test } from "vitest";
import { SETTING_KEYS } from "../../../src/domain/automations/run/settings.js";
import {
	BANNED_WORDS,
	OWNER_WORDS,
	ownerLabel,
	ownerSentence,
	ownerWords,
	SNAKE_CASE,
} from "../../../src/domain/design/owner_words.js";

const banned = (word: string) => BANNED_WORDS.find((b) => b.word === word);

describe("the owner's words (UI-02)", () => {
	test("a known word is the owner's, an unknown one only loses its underscores", () => {
		expect(ownerWords("provider_failure")).toBe(
			"a phone or voice service failed",
		);
		expect(ownerWords("pending_owner_approval")).toBe("waiting for your yes");
		expect(ownerWords("job_site_note")).toBe("job site note");
		expect(ownerWords("constructor")).toBe("constructor");
		expect(ownerWords("__proto__")).not.toContain("object");
	});

	test("a sentence that names stored values is read in the owner's words", () => {
		expect(
			ownerSentence("setting.quiet_hours, setting.per_trigger_per_day"),
		).toBe(
			"the setting for quiet hours, the setting for messages of one kind a day",
		);
		expect(ownerSentence("hours.weekly and locale.timezone")).toBe(
			"the opening hours and the time zone",
		);
		expect(ownerSentence("https://review.example/us")).toBe(
			"https://review.example/us",
		);
		expect(ownerSentence("setting.lapsed")).toBe("the setting for lapsed");
		expect(ownerSentence("approved wording for missed_call")).toBe(
			"approved wording for missed call",
		);
		expect(ownerSentence("the next run of the engine, or its approval")).toBe(
			"the next run, or its approval",
		);
	});

	test("a decision inside the rules is not an accepted offer, and what waits is never Prepared", () => {
		// The stored decision is "within the rules"; the price still waits for a yes.
		expect(ownerWords("accept")).toBe("within your rules");
		expect(ownerWords("prepared")).toBe("waiting for your yes");
		for (const shown of Object.values(OWNER_WORDS)) {
			expect(shown).not.toMatch(/\baccepted\b/);
			expect(shown).not.toMatch(/\bprepared\b/i);
		}
	});

	test("a stored name that stands alone is in sentence case; nothing else changes its case", () => {
		expect(ownerLabel("callback")).toBe("Callback");
		expect(ownerLabel("caller_hangup")).toBe("Caller hung up");
		expect(ownerLabel("pending_owner_approval")).toBe("Waiting for your yes");
		expect(ownerLabel("job_site_note")).toBe("Job site note");
		for (const theirs of [
			"my own words",
			"eBay",
			"ça va",
			"iPhone screen",
			"-",
			"",
			"a, b",
			"hours.weekly",
		])
			expect(ownerLabel(theirs), theirs).toBe(theirs);
		expect(ownerLabel("__proto__")).not.toContain("object");
	});

	test("the settings and the kinds of message read as words (L-3)", () => {
		expect(ownerSentence("setting.reminder_offsets_minutes")).toBe(
			"the setting for how long before a visit to remind",
		);
		expect(ownerSentence("setting.repeat_customer_min_jobs")).toBe(
			"the setting for how many jobs make a repeat customer",
		);
		expect(ownerLabel("job_event_sendable")).toBe("News about a job");
		expect(ownerSentence("hours.weekly")).toBe("the opening hours");
		expect(ownerSentence("topics.pet_policy")).toBe(
			"your answer about pet policy",
		);
		for (const key of SETTING_KEYS.filter((k) =>
			/_(?:minutes|min_jobs|max_sends|events|addresses|offsets)/.test(k),
		))
			expect(ownerWords(key), key).not.toBe(key.replaceAll("_", " "));
	});

	test("the owner is spoken to, not about", () => {
		expect(ownerSentence("a season run the owner approved")).toBe(
			"a season run you approved",
		);
		expect(ownerSentence("the owner's yes")).toBe("your yes");
	});

	test("no shown word is itself banned", () => {
		for (const shown of Object.values(OWNER_WORDS)) {
			for (const b of BANNED_WORDS)
				expect(b.pattern.test(shown), `${shown}: ${b.word}`).toBe(false);
			expect(SNAKE_CASE.test(shown), shown).toBe(false);
		}
	});

	test("turn off is fine, turns is not", () => {
		const turn = banned("turn");
		for (const fine of [
			"Turn reminders off",
			"Turn off",
			"off until you turn it on",
			"return",
		])
			expect(turn?.pattern.test(fine), fine).toBe(false);
		for (const not of ["12 turns", "1 turn", "Turns", "a turn of the caller"])
			expect(turn?.pattern.test(not), not).toBe(true);
	});

	test("each banned word is caught whole, whatever its case, and not inside another", () => {
		for (const [word, text] of [
			["outbox", "In the Outbox now"],
			["session", "Live sessions"],
			["token", "312 TOKENS"],
			["queue", "queued"],
			["audit", "Audit events"],
			["sha-256", "SHA-256 abc"],
			["read-only", "read-only"],
			["allow-listed", "short-lived, allow-listed"],
			["null", "null"],
			["tier", "tier 2 and above"],
		] as const)
			expect(banned(word)?.pattern.test(text), `${word}: ${text}`).toBe(true);
		for (const [word, text] of [
			["mint", "minting"],
			["tier", "frontier"],
			["null", "nullify"],
			["engine", "engineer"],
		] as const)
			expect(banned(word)?.pattern.test(text), `${word}: ${text}`).toBe(false);
	});

	test("a pattern carries no state from one page to the next", () => {
		for (const b of BANNED_WORDS) expect(b.pattern.global, b.word).toBe(false);
		expect(SNAKE_CASE.global).toBe(false);
		expect(SNAKE_CASE.test("job_site")).toBe(true);
		expect(SNAKE_CASE.test("job site, 2_5 x")).toBe(true);
		expect(SNAKE_CASE.test("a plain sentence")).toBe(false);
	});
});
