import { describe, expect, it } from "vitest";
import {
	extractDigits,
	FallbackConversation,
	MAX_FALLBACK_TURNS,
	matchYesNo,
} from "../../../src/receptionist/fallback_mode.js";

describe("fallback helpers", () => {
	it("extracts spoken and typed digits in order", () => {
		expect(extractDigits("four one six, 555 oh one nine nine")).toBe(
			"4165550199",
		);
		expect(extractDigits("Ana")).toBe("");
	});

	it("matches yes and no by speech or keypad, and refuses mixed answers", () => {
		expect(matchYesNo({ kind: "speech", text: "Yeah, that's right" })).toBe(
			"yes",
		);
		expect(matchYesNo({ kind: "speech", text: "no it's wrong" })).toBe("no");
		expect(matchYesNo({ kind: "speech", text: "yes no" })).toBe("unclear");
		expect(matchYesNo({ kind: "dtmf", digits: "1#" })).toBe("yes");
		expect(matchYesNo({ kind: "dtmf", digits: "2" })).toBe("no");
		expect(matchYesNo({ kind: "silence" })).toBe("unclear");
	});
});

describe("FallbackConversation", () => {
	it("a declined read-back asks for the number again", () => {
		const f = new FallbackConversation({
			caller_id: null,
			default_country: "CA",
		});
		f.start("sorry");
		f.handle({ kind: "speech", text: "Bo" });
		f.handle({
			kind: "speech",
			text: "four one six five five five zero one nine nine",
		});
		const no = f.handle({ kind: "dtmf", digits: "2" });
		expect(no.lines[0]).toMatch(/right number/);
		expect(f.captured().phone_confirmed).toBe(false);
	});

	it("is bounded: after the cap it closes with what it has, unconfirmed", () => {
		const f = new FallbackConversation({
			caller_id: null,
			default_country: "CA",
		});
		f.start("sorry");
		let last = f.handle({ kind: "speech", text: "Bo" });
		for (let i = 1; i < MAX_FALLBACK_TURNS && !last.done; i++)
			last = f.handle({ kind: "silence" });
		expect(last.done).toBe(true);
		expect(f.captured()).toMatchObject({ name: "Bo", phone_confirmed: false });
	});
});
