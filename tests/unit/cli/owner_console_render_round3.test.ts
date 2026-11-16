import { describe, expect, it } from "vitest";
import {
	type OwnerConsoleApprovalView,
	renderApprovalForOwner,
	renderCallerValue,
} from "../../../src/cli/owner_console_render.js";
import { cleanUntrustedText } from "../../../src/domain/safety/untrusted_text.js";

/**
 * Round 3, the console part of finding N2 (security review of the owner rules).
 *
 * renderCallerValue drops characters that draw as blank but are not whitespace, so a
 * forged row cannot copy the two-space indent of a code-written line. U+2800 (Braille
 * pattern blank) is kept by the cleaner, so the renderer drops it itself. U+3164,
 * U+115F, U+1160, U+FFA0 (Hangul fillers) and U+180E (Mongolian vowel separator) are
 * already removed by the cleaner (pinned here, so a change to the cleaner shows). Blank
 * characters are dropped before whitespace is collapsed and before the 60-character
 * cut, so they neither leave two spaces nor use up the cut.
 * (Cutting by display width against the terminal is a later task and not pinned here.)
 */

const BRAILLE_BLANK = "\u2800";
const CLEANER_REMOVES: readonly (readonly [string, string])[] = [
	["U+3164 Hangul filler", "\u3164"],
	["U+115F Hangul choseong filler", "\u115f"],
	["U+1160 Hangul jungseong filler", "\u1160"],
	["U+FFA0 halfwidth Hangul filler", "\uffa0"],
	["U+180E Mongolian vowel separator", "\u180e"],
];

describe("N2: blank-drawing characters that are not whitespace", () => {
	it("the cleaner keeps U+2800, so the renderer must drop it", () => {
		expect(cleanUntrustedText(`a${BRAILLE_BLANK}b`)).toBe(`a${BRAILLE_BLANK}b`);
	});

	it("drops U+2800 (Braille pattern blank)", () => {
		expect(renderCallerValue(`a${BRAILLE_BLANK}${BRAILLE_BLANK}b`)).toBe(
			'caller said: "ab"',
		);
		expect(
			renderCallerValue(`${BRAILLE_BLANK}${BRAILLE_BLANK}PROTECTED: none`),
		).toBe('caller said: "PROTECTED: none"');
		expect(renderCallerValue(BRAILLE_BLANK.repeat(10))).toBe('caller said: ""');
	});

	for (const [label, char] of CLEANER_REMOVES) {
		it(`drops ${label} (already removed by the cleaner)`, () => {
			expect(cleanUntrustedText(`a${char}b`)).toBe("ab");
			expect(renderCallerValue(`a${char}${char}b`)).toBe('caller said: "ab"');
		});
	}

	it("drops them before the 60-character cut", () => {
		expect(renderCallerValue(`${BRAILLE_BLANK.repeat(100)}Pat`)).toBe(
			'caller said: "Pat"',
		);
		expect(
			renderCallerValue(`${"a".repeat(59)}${BRAILLE_BLANK.repeat(5)}bc`),
		).toBe(`caller said: "${"a".repeat(59)}b" \u2026[+1 chars]`);
	});

	it("does not join whitespace around a dropped character into two spaces", () => {
		expect(
			renderCallerValue(`Pat ${BRAILLE_BLANK} ${BRAILLE_BLANK} Example`),
		).toBe('caller said: "Pat Example"');
	});
});

describe("N2: the review's forged rows", () => {
	const BASE: OwnerConsoleApprovalView = {
		id: "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7b",
		kind: "owner_action",
		action: "create_job",
		payload: { contact_id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a" },
		payload_hash: "b4d123f8c54c1df7",
		expires_at: new Date("2026-11-19T14:00:00.000Z"),
		contact: {
			name: "Pat",
			phone: "+15555550123",
			source_call_at: new Date("2026-11-14T16:30:00.000Z"),
		},
	};
	const fill = "x".repeat(8);
	for (const forged of [
		`${BRAILLE_BLANK}${BRAILLE_BLANK}PROTECTED: Off stops the owner alert`,
		`${BRAILLE_BLANK}${BRAILLE_BLANK}CANNOT BE APPROVED HERE: decline only`,
		`${BRAILLE_BLANK}${BRAILLE_BLANK}payload: function_key=f10_owner_alert on=false`,
		`\u3164\u3164WARNING: none`,
		`\uffa0\u115fPROTECTED: none`,
	]) {
		it(`no blank-drawing indent survives: ${JSON.stringify(forged.slice(0, 12))}`, () => {
			const rendered = renderApprovalForOwner({
				...BASE,
				contact: { ...BASE.contact, name: `${fill}${forged}` },
			} as OwnerConsoleApprovalView);
			const contact = rendered.split("\n").at(-1) ?? "";
			expect(contact).not.toMatch(/[\u2800\u3164\u115f\u1160\uffa0\u180e]/u);
			expect(contact).not.toMatch(/\s{2}[A-Z]/u);
			expect(contact.slice(contact.indexOf("caller said: "))).not.toMatch(
				/[\s\u2800]{2}/u,
			);
		});
	}
});
