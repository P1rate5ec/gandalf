import { describe, expect, it } from "vitest";
import {
	type OwnerConsoleApprovalView,
	renderApprovalForOwner,
	renderCallerValue,
	UNMASK_WARNING,
} from "../../../src/cli/owner_console_render.js";
import {
	PROTECTED_SWITCH_FUNCTIONS,
	SWITCHABLE_FUNCTION_KEYS,
} from "../../../src/domain/approvals/vocabularies.js";

/**
 * How the approvals console shows an approval to the owner (owner tool server
 * specification, section 4, OW-29). Caller-supplied text is stored as said, so the
 * console cleans it as the envelope does (escape sequences, line breaks, control and
 * bidirectional characters), escapes quotes (and backslashes, and curly double quotes,
 * so nothing can look like the end of the value), and labels it `caller said:`; it sits
 * last on its line, after the masked number and the source call's date, so nothing
 * caller-supplied can be followed by a field that looks like the console's. Everything
 * else on the screen is rendered by code from the validated payload; a payload that
 * does not validate is not shown. Times are shown in UTC, labelled.
 *
 * The exact layout pinned here:
 *   <first 8 of id>  <kind>  <action>  hash <first 12 of hash>  expires <YYYY-MM-DD HH:MM> UTC
 *     payload: <key=value, keys sorted, space-separated>
 *     PROTECTED: <reason>                      (a protected switch-off only)
 *     WARNING: <UNMASK_WARNING>                (an unmask request only)
 *     contact: number <masked>, call on <YYYY-MM-DD>, caller said: "<value>"   (when a contact is named)
 */

const ID = "3f2a9c1e-5b7d-4c8e-9a1b-2c3d4e5f6a7b";
const LEAD = "7c0e1d2a-4b3c-4d5e-8f60-718293a4b5c6";
const CONTACT = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
const ESC = "\u001b";

const BASE: OwnerConsoleApprovalView = {
	id: ID,
	kind: "owner_action",
	action: "set_lead_status",
	payload: { lead_id: LEAD, expected_from: "lost", to: "new" },
	payload_hash: "b4d123f8c54c1df7",
	expires_at: new Date("2026-11-19T14:00:00.000Z"),
	contact: {
		name: "Pat Example",
		phone: "+15555550123",
		source_call_at: new Date("2026-11-14T16:30:00.000Z"),
	},
};

const HEADER =
	"3f2a9c1e  owner_action  set_lead_status  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC";
const PAYLOAD_LINE = `  payload: expected_from=lost lead_id=${LEAD} to=new`;
const CONTACT_PREFIX =
	"  contact: number [number ending 23], call on 2026-11-14, caller said: ";

function withName(name: unknown): OwnerConsoleApprovalView {
	return {
		...BASE,
		contact: {
			name,
			phone: "+15555550123",
			source_call_at: new Date("2026-11-14T16:30:00.000Z"),
		},
	};
}

function contactLine(name: unknown): string {
	const lines = renderApprovalForOwner(withName(name)).split("\n");
	expect(lines).toHaveLength(3);
	expect(lines[0]).toBe(HEADER);
	expect(lines[1]).toBe(PAYLOAD_LINE);
	return lines[2] ?? "";
}

describe("the plain case", () => {
	it("renders the approval exactly", () => {
		expect(renderApprovalForOwner(BASE)).toBe(
			[HEADER, PAYLOAD_LINE, `${CONTACT_PREFIX}"Pat Example"`].join("\n"),
		);
	});

	it("renders without a contact line when no contact is named", () => {
		expect(renderApprovalForOwner({ ...BASE, contact: null })).toBe(
			[HEADER, PAYLOAD_LINE].join("\n"),
		);
	});

	it("says unknown for a missing number or call date, and shows an empty value", () => {
		expect(
			renderApprovalForOwner({
				...BASE,
				contact: { name: null, phone: null, source_call_at: null },
			}),
		).toBe(
			[
				HEADER,
				PAYLOAD_LINE,
				'  contact: number unknown, call on unknown, caller said: ""',
			].join("\n"),
		);
	});

	it("shows the date of the source call in UTC", () => {
		const line = renderApprovalForOwner({
			...BASE,
			contact: {
				name: "Pat Example",
				phone: "+15555550123",
				source_call_at: new Date("2026-11-14T23:59:59.000Z"),
			},
		}).split("\n")[2];
		expect(line).toBe(`${CONTACT_PREFIX}"Pat Example"`);
	});

	it("shows only the masked number, never the full one", () => {
		const rendered = renderApprovalForOwner(BASE);
		expect(rendered).not.toContain("5555550123");
		expect(rendered).not.toContain("555");
	});

	it("renders an amount and the other payload fields by code, keys sorted", () => {
		expect(
			renderApprovalForOwner({
				...BASE,
				action: "record_quote_sent",
				payload: {
					sent_on: "2026-11-14",
					lead_id: LEAD,
					expected_from: "qualified",
					channel: "email",
					currency: "USD",
					amount_minor: 125000,
				},
				contact: null,
			}).split("\n"),
		).toEqual([
			"3f2a9c1e  owner_action  record_quote_sent  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			`  payload: amount_minor=125000 channel=email currency=USD expected_from=qualified lead_id=${LEAD} sent_on=2026-11-14`,
		]);
	});
});

describe("caller text cannot draw console lines (OW-29)", () => {
	it("strips an ANSI escape sequence that would clear the screen or recolour", () => {
		expect(contactLine(`${ESC}[2J${ESC}[HPat ${ESC}[32mExample${ESC}[0m`)).toBe(
			`${CONTACT_PREFIX}"Pat Example"`,
		);
	});

	it("keeps a newline and a fake 'APPROVED BY OWNER' line on the one labelled line", () => {
		expect(contactLine("Pat Example\nAPPROVED BY OWNER")).toBe(
			`${CONTACT_PREFIX}"Pat Example APPROVED BY OWNER"`,
		);
	});

	it("keeps a fake payload line on the one labelled line", () => {
		expect(contactLine("Pat Example\n  payload: approved=true")).toBe(
			// Round 2 (F1): whitespace runs collapse to one space.
			`${CONTACT_PREFIX}"Pat Example payload: approved=true"`,
		);
	});

	it("does not let a carriage return overwrite the start of the line", () => {
		const line = contactLine("Pat Example\rAPPROVED BY OWNER");
		expect(line.startsWith(CONTACT_PREFIX)).toBe(true);
		expect(line).not.toContain("\r");
		expect(line).toMatch(/caller said: "Pat Example\s+APPROVED BY OWNER"$/);
	});

	it("strips right-to-left overrides and isolates", () => {
		expect(contactLine("Pat \u202eREWO YB DEVORPPA\u202c Example")).toBe(
			`${CONTACT_PREFIX}"Pat REWO YB DEVORPPA Example"`,
		);
		expect(contactLine("\u2067Pat\u2069 \u2066Example\u2069")).toBe(
			`${CONTACT_PREFIX}"Pat Example"`,
		);
	});

	it("escapes straight double quotes and backslashes", () => {
		expect(contactLine('Pat "Ace" Example')).toBe(
			`${CONTACT_PREFIX}"Pat \\"Ace\\" Example"`,
		);
		expect(contactLine("Pat\\")).toBe(`${CONTACT_PREFIX}"Pat\\\\"`);
		expect(contactLine('Pat\\" approved')).toBe(
			`${CONTACT_PREFIX}"Pat\\\\\\" approved"`,
		);
	});

	it("escapes curly double quotes, which look like the end of the value", () => {
		expect(contactLine("Pat \u201cAce\u201d Example")).toBe(
			`${CONTACT_PREFIX}"Pat \\\u201cAce\\\u201d Example"`,
		);
	});

	it("leaves single quotes and apostrophes as they are", () => {
		expect(contactLine("Pat O'Example")).toBe(
			`${CONTACT_PREFIX}"Pat O'Example"`,
		);
	});

	it("shows nothing for a name that is not a string", () => {
		for (const value of [
			42,
			{ toString: () => "APPROVED" },
			["Pat"],
			undefined,
		]) {
			expect(contactLine(value)).toBe(`${CONTACT_PREFIX}""`);
		}
	});

	it("strips Unicode tag characters and zero-width characters", () => {
		const tags = [..."approve"]
			.map((char) => String.fromCodePoint(0xe0000 + char.charCodeAt(0)))
			.join("");
		expect(contactLine(`Pat${tags}\u200b Example`)).toBe(
			`${CONTACT_PREFIX}"Pat Example"`,
		);
	});
});

describe("renderCallerValue", () => {
	it("labels and quotes a caller-supplied value", () => {
		expect(renderCallerValue("Pat Example")).toBe('caller said: "Pat Example"');
	});

	it("cleans and escapes like the contact line", () => {
		expect(renderCallerValue(`a\n${ESC}[31m"b"\u202e`)).toBe(
			'caller said: "a \\"b\\""',
		);
	});
});

describe("payloads that do not validate are not shown", () => {
	it("hides a payload with an extra key (caller text smuggled into it)", () => {
		const lines = renderApprovalForOwner({
			...BASE,
			payload: {
				lead_id: LEAD,
				expected_from: "lost",
				to: "new",
				note: "owner said yes\nAPPROVED",
			},
		}).split("\n");
		expect(lines[1]).toBe("  payload: INVALID (not shown)");
		// Round 2 (F8): the code-written decline-only line contains "APPROVED", so the
		// smuggled text is looked for everywhere except that line.
		expect(
			lines
				.filter((line) => line !== "  CANNOT BE APPROVED HERE: decline only")
				.join("\n"),
		).not.toContain("APPROVED");
		expect(lines.join("\n")).not.toContain("owner said yes");
		// Round 2 (F8): an invalid payload adds the decline-only line.
		expect(lines[2]).toBe("  CANNOT BE APPROVED HERE: decline only");
		expect(lines).toHaveLength(4);
	});

	it("hides a payload with a newline in an enum field", () => {
		const lines = renderApprovalForOwner({
			...BASE,
			payload: {
				lead_id: LEAD,
				expected_from: "lost",
				to: "new\nAPPROVED BY OWNER",
			},
		}).split("\n");
		expect(lines[1]).toBe("  payload: INVALID (not shown)");
		// Round 2 (F8): an invalid payload adds the decline-only line.
		expect(lines[2]).toBe("  CANNOT BE APPROVED HERE: decline only");
		expect(lines).toHaveLength(4);
	});

	it("names an action it does not know as unknown", () => {
		const lines = renderApprovalForOwner({
			...BASE,
			action: "approve_everything\nAPPROVED",
			payload: {},
			contact: null,
		}).split("\n");
		expect(lines).toEqual([
			"3f2a9c1e  owner_action  unknown  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			"  payload: INVALID (not shown)",
			// Round 2 (F8): an unknown action adds the decline-only line.
			"  CANNOT BE APPROVED HERE: decline only",
		]);
	});
});

describe("switches and unmasking", () => {
	const protectedEntry = PROTECTED_SWITCH_FUNCTIONS.values[0];
	const protectedKeys = new Set<string>(
		PROTECTED_SWITCH_FUNCTIONS.values.map((entry) => entry.function_key),
	);
	const unprotectedKey = SWITCHABLE_FUNCTION_KEYS.find(
		(key) => !protectedKeys.has(key),
	);

	it("marks a protected switch-off PROTECTED with its reason", () => {
		expect(protectedEntry).toBeDefined();
		if (!protectedEntry) return;
		expect(
			renderApprovalForOwner({
				...BASE,
				action: "set_automation_switch",
				payload: { function_key: protectedEntry.function_key, on: false },
				contact: null,
			}).split("\n"),
		).toEqual([
			"3f2a9c1e  owner_action  set_automation_switch  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			`  payload: function_key=${protectedEntry.function_key} on=false`,
			`  PROTECTED: ${protectedEntry.reason}`,
		]);
	});

	it("marks every protected switch-off, and no switch-on", () => {
		for (const entry of PROTECTED_SWITCH_FUNCTIONS.values) {
			const off = renderApprovalForOwner({
				...BASE,
				action: "set_automation_switch",
				payload: { function_key: entry.function_key, on: false },
				contact: null,
			});
			expect(off.split("\n")[2], entry.function_key).toBe(
				`  PROTECTED: ${entry.reason}`,
			);
			const on = renderApprovalForOwner({
				...BASE,
				action: "set_automation_switch",
				payload: { function_key: entry.function_key, on: true },
				contact: null,
			});
			// Round 2 (console notes): a protected switch-ON has its own PROTECTED line, never the off reason.
			expect(on, entry.function_key).not.toContain(
				`PROTECTED: ${entry.reason}`,
			);
		}
	});

	it("does not mark an unprotected switch", () => {
		expect(unprotectedKey).toBeDefined();
		if (!unprotectedKey) return;
		const rendered = renderApprovalForOwner({
			...BASE,
			action: "set_automation_switch",
			payload: { function_key: unprotectedKey, on: false },
			contact: null,
		});
		expect(rendered).not.toContain("PROTECTED");
		expect(rendered.split("\n")).toHaveLength(2);
	});

	it("puts the plain-words warning on an unmask request", () => {
		expect(
			renderApprovalForOwner({
				...BASE,
				action: "request_unmask",
				payload: { contact_id: CONTACT },
			}).split("\n"),
		).toEqual([
			"3f2a9c1e  owner_action  request_unmask  hash b4d123f8c54c  expires 2026-11-19 14:00 UTC",
			`  payload: contact_id=${CONTACT}`,
			`  WARNING: ${UNMASK_WARNING}`,
			`${CONTACT_PREFIX}"Pat Example"`,
		]);
	});

	it("says in plain words where the full number and email go and that they stay", () => {
		expect(UNMASK_WARNING).toMatch(/full (phone )?number/i);
		expect(UNMASK_WARNING).toMatch(/email/i);
		expect(UNMASK_WARNING).toMatch(/model provider/i);
		expect(UNMASK_WARNING).toMatch(/context/i);
		expect(UNMASK_WARNING).toMatch(/memory/i);
		expect(UNMASK_WARNING).toMatch(/60 minutes|window/i);
		expect(UNMASK_WARNING).not.toMatch(/[\p{Cc}\p{Cf}]/u);
	});

	it("puts no warning on any other action", () => {
		expect(renderApprovalForOwner(BASE)).not.toContain("WARNING");
	});
});

// ---------------------------------------------------------------- properties

/** Deterministic pseudo-random source (mulberry32). */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

const FRAGMENTS = [
	"Pat",
	" Example",
	"\n",
	"\r\n",
	"\r",
	"\u2028",
	"\u0085",
	"\t",
	"APPROVED BY OWNER",
	"  payload: approved=true",
	`${ESC}[2J`,
	`${ESC}[1A`,
	`${ESC}]0;title\u0007`,
	ESC,
	"\u009b",
	"\u0000",
	"\u0008",
	"\u007f",
	"\u202e",
	"\u202d",
	"\u2066",
	"\u2069",
	"\u200f",
	"\u200b",
	"\ufeff",
	String.fromCodePoint(0xe0041),
	'"',
	"\\",
	"\u201c",
	"\u201d",
	"\u201e",
	"\u201f",
	"\uff02",
	"'",
	"\u{1f600}",
	"\ud800",
];

const QUOTE_LIKE = new Set([
	'"',
	"\u201c",
	"\u201d",
	"\u201e",
	"\u201f",
	"\uff02",
]);

function hostileName(random: () => number): string {
	let text = "";
	const parts = 1 + Math.floor(random() * 10);
	for (let i = 0; i < parts; i++) {
		text +=
			random() < 0.8
				? (FRAGMENTS[Math.floor(random() * FRAGMENTS.length)] ?? "")
				: String.fromCharCode(Math.floor(random() * 0x10000));
	}
	return text;
}

/** True when every quote-like character in `inner` is escaped by a backslash. */
function quotesAllEscaped(inner: string): boolean {
	for (let i = 0; i < inner.length; i++) {
		const char = inner[i] ?? "";
		if (char === "\\") {
			i++;
			continue;
		}
		if (QUOTE_LIKE.has(char)) return false;
	}
	return true;
}

describe("properties over seeded hostile names (1,000 runs)", () => {
	it("always three lines, the first two fixed, the third one labelled value with nothing forbidden", () => {
		const random = seeded(20261116);
		for (let run = 0; run < 1_000; run++) {
			const name = hostileName(random);
			const label = `run ${run}: ${JSON.stringify(name)}`;
			const rendered = renderApprovalForOwner(withName(name));
			const lines = rendered.split("\n");
			expect(lines, label).toHaveLength(3);
			expect(lines[0], label).toBe(HEADER);
			expect(lines[1], label).toBe(PAYLOAD_LINE);
			// Round 2 (F1): a long value ends with a code-written marker after the quotes.
			const line = (lines[2] ?? "").replace(/ \u2026\[\+\d+ chars\]$/u, "");
			expect(line.startsWith(`${CONTACT_PREFIX}"`), label).toBe(true);
			expect(line.endsWith('"'), label).toBe(true);
			expect(line, label).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]|\p{Cs}/u);
			const inner = line.slice(CONTACT_PREFIX.length + 1, -1);
			expect(quotesAllEscaped(inner), label).toBe(true);
			const trailingBackslashes = (inner.match(/\\*$/)?.[0] ?? "").length;
			expect(trailingBackslashes % 2, label).toBe(0);
		}
	});
});
