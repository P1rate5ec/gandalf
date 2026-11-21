// Wave 3 task 4 (S6; K-08; W3P-15 as corrected by the coordinator on 2026-11-21): what
// `needs_contact_details` tells the model. The text is read by the model, never spoken. Pinned
// as properties, not as a paragraph. For every tool that returns the refusal, its guidance
//   (a) names what THIS request needs: a phone number for a text, an email address for an email,
//       either for a booking or a hold;
//   (b) names no channel the request does not need (a caller who confirmed a name and a number
//       and asks for an email must not be sent round to the number again);
//   (c) says the detail is read back, with save_caller_details, on this call;
//   (d) holds no stored value and is the same refusal whether or not a record exists.
//
// Each test names, in one comment, the wrong implementation it must kill ("Kills: ...").
import { afterEach, describe, expect, test } from "vitest";
import type { ToolResult } from "../../../src/tools/registry.js";
import { CallHarness } from "../tools/harness.js";
import {
	ALL_ON,
	confirmDetails,
	LINE,
	linkedMarkedContact,
	SLOT,
	STORED_EMAIL,
} from "./w3_call_confirmed_support.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

const PHONE = /\bphone number\b/i;
const EMAIL = /\be-?mail\b/i;
/** Any word that points at a number to call or text. */
const PHONE_WORDS = /\b(phone|number|text|sms)\b/i;

interface Case {
	tool: string;
	args: Record<string, unknown>;
	names: RegExp[];
	never: RegExp[];
}

const CASES: Record<string, Case> = {
	"a text": {
		tool: "request_confirmation_message",
		args: { channel: "sms" },
		names: [PHONE],
		never: [EMAIL],
	},
	"an email": {
		tool: "request_confirmation_message",
		args: { channel: "email" },
		names: [EMAIL],
		never: [PHONE_WORDS],
	},
	"a booking": {
		tool: "book_appointment",
		args: { starts_at: SLOT, purpose: "estimate" },
		names: [PHONE, EMAIL],
		never: [],
	},
	"a hold": {
		tool: "request_product_hold",
		args: { sku: "TILE-01", quantity: 1 },
		names: [PHONE, EMAIL],
		never: [],
	},
};
const NAMES = Object.keys(CASES);
const caseOf = (name: string): Case => {
	const found = CASES[name];
	if (found === undefined) throw new Error(`no case ${name}`);
	return found;
};

async function refusal(call: CallHarness, c: Case): Promise<ToolResult> {
	const result = await call.tool(c.tool, c.args);
	expect(result).toMatchObject({
		status: "refused",
		code: "needs_contact_details",
	});
	return result;
}

function guidanceOf(result: ToolResult): string {
	const guidance = result.data?.guidance;
	if (typeof guidance !== "string") throw new Error("no guidance text");
	return guidance;
}

/** (a), (b), (c) and the value-free half of (d). */
function expectGuidance(guidance: string, c: Case): void {
	for (const word of c.names) expect(guidance).toMatch(word);
	for (const word of c.never) expect(guidance).not.toMatch(word);
	expect(guidance).toMatch(/\bread\b[^.]*\bback\b/i);
	expect(guidance).toMatch(/\bon this call\b/i);
	expect(guidance).toContain("save_caller_details");
	// No digit, no address, nothing about a record.
	expect(guidance).not.toMatch(/\d|@/);
	expect(guidance).not.toMatch(/\b(on record|on file|stored|on our system)\b/i);
}

describe("needs_contact_details tells the model what this request needs (W3P-15)", () => {
	// Kills: one text for every request that names "name and number" (it loops an email request);
	// the old guidance, which never says the read-back must be on this call.
	test.each(NAMES)(
		"%s: the guidance names what the request needs, read back on this call",
		async (name) => {
			const c = caseOf(name);
			h = await CallHarness.open({ config: ALL_ON });
			expectGuidance(guidanceOf(await refusal(h, c)), c);
		},
	);

	// Kills: a guidance that differs when the caller ID matches a record, or that quotes what is
	// stored (an oracle on whether a record exists and what it holds).
	test.each(NAMES)(
		"%s: the same refusal whether or not a record exists",
		async (name) => {
			const c = caseOf(name);
			h = await CallHarness.open({ config: ALL_ON });
			const withoutRecord = await refusal(h, c);
			const other = await h.otherCall("call-2", LINE);
			await linkedMarkedContact(other);
			const withRecord = await refusal(other, c);
			expect(withRecord).toEqual(withoutRecord);
			const guidance = guidanceOf(withRecord);
			for (const stored of [STORED_EMAIL, "Stored Name", LINE, LINE.slice(1)])
				expect(guidance).not.toContain(stored);
		},
	);

	// Kills: after a name and a number were agreed, an email request is answered "read the name
	// and number back" again (the loop the plan's wording allowed).
	test("an email request after a number was confirmed asks for an email address only", async () => {
		const c = caseOf("an email");
		h = await CallHarness.open({ config: ALL_ON });
		await h.saveContact("Ana Lima", "+1 416 555 0101");
		expectGuidance(guidanceOf(await refusal(h, c)), c);
	});

	// Kills: after an email was agreed, a text request is answered with the email again, or with
	// no mention of the number it needs.
	test("a text request after an email was confirmed asks for a phone number only", async () => {
		const c = caseOf("a text");
		h = await CallHarness.open({ config: ALL_ON });
		await confirmDetails(h, {
			full_name: "Ana Lima",
			email: "ana@example.com",
		});
		expectGuidance(guidanceOf(await refusal(h, c)), c);
	});
});
