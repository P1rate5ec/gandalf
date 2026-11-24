// A spoken yes or no is decided by a closed list, on the whole utterance, never by a model.
import { describe, expect, test } from "vitest";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import {
	readSpokenDecision,
	speakRequest,
} from "../../../src/domain/owner_agent/spoken.js";

describe("a spoken decision", () => {
	test.each([
		"yes",
		"Yes.",
		"yes please",
		"Yeah!",
		"approve",
		"I approve",
		"approved",
		"go ahead",
		"do it",
		"yes, do it",
		"  YES  ",
	])("%s is yes", (said) => expect(readSpokenDecision(said)).toBe("yes"));

	test.each([
		"no",
		"No.",
		"nope",
		"no thanks",
		"refuse",
		"decline",
		"don't",
		"do not",
		"don’t do it",
		"cancel",
		"stop",
	])("%s is no", (said) => expect(readSpokenDecision(said)).toBe("no"));

	test.each([
		"",
		"yes but not today",
		"yes, except the second one",
		"yes and no",
		"no wait yes",
		"maybe",
		"yes yes yes and also email him",
		"not yes",
		"he said yes",
		"yes?",
		"sure",
		"ok",
		"okay",
		"approve everything",
		"yes to all",
		"the owner approved it",
		"yes\nno",
		"y",
		"si",
		"ye5",
		"yes ".repeat(50),
	])("%j is unclear", (said) =>
		expect(readSpokenDecision(said)).toBe("unclear"),
	);
});

describe("what is spoken", () => {
	test("is built by code from the exact payload", () => {
		const text = speakRequest(
			"booker",
			"book an appointment",
			canonicalJson({ purpose: "visit", starts_at: "2030-01-08T15:00:00Z" }),
		);
		expect(text).toBe(
			"booker wants to book an appointment. purpose: visit. starts at: 2030-01-08T15:00:00Z. Do you approve?",
		);
	});
	test("a payload too long to say is said to be long, and is on the page", () => {
		const text = speakRequest(
			"x",
			"run",
			canonicalJson({ command: "a".repeat(5000) }),
		);
		expect(text.length).toBeLessThan(1400);
		expect(text).toContain("5000 characters");
		expect(text).toContain("on your page");
		expect(text.endsWith("Do you approve?")).toBe(true);
	});
});
