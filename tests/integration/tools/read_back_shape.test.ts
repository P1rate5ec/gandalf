// Task 4 fix round 1, F2 (task-4-brief.md, "Task 4 amendment after review"; review
// Important 2), with the coordinator's rulings on the fix-round concerns: each name and
// address fragment must have the shape of what it claims to be; a fragment that fails is
// blocked exactly like a guard block, with the violation kind `fragment_shape`. The guard
// still runs on a shape-blocked fragment and `violation_kinds` is the union.
// - Any control character (newline, tab, ...) is a shape block. Otherwise the fragment is
//   trimmed and inner whitespace runs are collapsed to one space before any check.
// - Word and character caps apply to the raw (collapsed) fragment only: name at most 5
//   words and 80 characters; address at most 16 words and 160 characters.
// - Character and period rules apply to the raw and the spoken form. name: letters (any
//   script), combining marks, spaces, hyphens, apostrophes; a period only after an initial
//   or Mr/Mrs/Ms/Dr/Jr/Sr/St. address: letters, digits, spaces, commas, hyphens,
//   apostrophes, # and /; a period only after a single letter or a listed abbreviation.
// Every value here was checked against a scratchpad reference implementation of these
// rules (ref_f1f2.ts, never in the repository): the guard itself reports nothing for any
// refusal below, so its only blocking kind is fragment_shape.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents, toolInvocations } from "../../../src/db/schema.js";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

async function auditData(harness: CallHarness, action: string) {
	const rows = await harness.deps.db
		.select({ action: auditEvents.action, data: auditEvents.data })
		.from(auditEvents)
		.where(eq(auditEvents.callId, harness.callId));
	return rows.filter((r) => r.action === action).map((r) => r.data);
}

async function expectShapeBlock(
	args: Record<string, string>,
	field: "name" | "address",
): Promise<void> {
	h = await CallHarness.open();
	const r = await h.tool("save_caller_details", args);
	expect(r).toMatchObject({
		status: "needs_correction",
		code: "unsafe_read_back",
		data: { fields: [field] },
	});
	expect(r.speak).toBeUndefined();
	expect(await h.actionCount()).toBe(0);
	expect(await auditData(h, "read_back_blocked")).toEqual([
		{
			tool_name: "save_caller_details",
			fields: [field],
			violation_kinds: ["fragment_shape"],
		},
	]);
}

/** The reviewer's two probes (review Important 2). */
const SENTENCE_NAME =
	"Ann Lee. Your deck is booked for Friday morning and the installation is included";
const SENTENCE_ADDRESS =
	"12 Maple Road. Your order is confirmed and the warranty covers everything for life";

describe("read-back fragments must have the shape of a name or an address (F2)", () => {
	test("the reviewer's sentences in a name and an address are refused as fragment_shape", async () => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: SENTENCE_NAME,
			address: SENTENCE_ADDRESS,
		});
		expect(r).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
		});
		expect([...((r.data?.fields as string[]) ?? [])].sort()).toEqual([
			"address",
			"name",
		]);
		expect(r.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		const [blocked] = (await auditData(h, "read_back_blocked")) as {
			violation_kinds: string[];
		}[];
		expect(blocked?.violation_kinds).toEqual(["fragment_shape"]);
	});

	test.each([
		["over the word cap (6 words)", "Ann Marie Louise Lee Smith Jones"],
		[
			"a sentence after an initial, over the word cap",
			"Ann B. Your deck is booked",
		],
		[
			"over the character cap (85 characters, 4 words)",
			"Maximiliana Bartholomewsdottir-Featherstonehaugh Wolfeschlegelsteinhausen Abercrombie",
		],
		["a digit", "Ann Lee 2"],
		["a sentence terminator followed by more words", "Ann Lee. Call Me"],
		["an exclamation mark", "Ann Lee!"],
		["a question mark", "Ann Lee?"],
		["a semicolon", "Ann; Lee"],
		["a colon", "Ann: Lee"],
		["quotes", 'Ann "Lee"'],
		["a comma", "Lima, Ana"],
		["a period after a word that is not an initial or listed", "Ann Lee Esq."],
		["a newline followed by a sentence", "Ann Lee\nDeck is booked"],
	])("a name with %s is refused", async (_rule, full_name) => {
		await expectShapeBlock({ full_name }, "name");
	});

	test.each([
		[
			"over the word cap (17 words)",
			"12 Maple Road North East Side Of The Big Old Green Park Near The Old Mill Lane",
		],
		[
			"over the character cap (162 characters, 10 words)",
			"Apartment Twelve, Featherstonehaugh-Wolfeschlegelsteinhausenbergerdorff Boulevard Northwest, Saint-Jean-sur-Richelieu-de-Bellechasse-et-Montmagny, Ontario, Canada",
		],
		[
			"a sentence terminator followed by more words",
			"12 Maple Road. Call me back",
		],
		["an exclamation mark", "12 Maple Road!"],
		["a question mark", "12 Maple Road?"],
		["a semicolon", "12 Maple Road; Unit 4"],
		["a colon", "12 Maple Road: Unit 4"],
		["quotes", '12 "Maple" Road'],
		["a period after a word that is not listed", "12 Maple Blvd. Unit. 4"],
		["a tab", "12 Maple Road\tUnit 4"],
	])("an address with %s is refused", async (_rule, address) => {
		await expectShapeBlock({ full_name: "Ann Lee", address }, "address");
	});

	test.each([
		"Ann-Marie O'Neil",
		"J. R. Smith",
		"Dr. Ana Lima Jr.",
		"José Álvarez",
		"Nguyễn Thị Minh",
	])("an ordinary name is read back: %s", async (full_name) => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", { full_name });
		expect(r.status).toBe("needs_confirmation");
		// Not pinned exactly: "Jr." is followed by the read-back's own period ("Jr..").
		expect(r.speak).toContain(`I have your name as ${full_name}`);
		expect(await h.auditActions()).not.toContain("read_back_blocked");
	});

	test.each([
		["12 Maple Rd., Apt. 4", "12 Maple Rd., Apt. 4"],
		[
			"Unit 1204, 7421 Yonge Street, North York, Ontario M2M 3X2",
			"Unit 1 2 0 4, 7 4 2 1 Yonge Street, North York, Ontario M2M 3X2",
		],
		[
			// raw: 11 words. Spoken, with the digits spelled, it is 17: the caps apply to the
			// raw form only (coordinator ruling 1), so it is read back.
			"Unit 1204, 7421 Yonge Street, North York, Ontario M2M 3X2, Canada",
			"Unit 1 2 0 4, 7 4 2 1 Yonge Street, North York, Ontario M2M 3X2, Canada",
		],
		["PO Box 12, St. Jacobs", "PO Box 12, St. Jacobs"],
		["45 Elm St. W, #3", "45 Elm St. W, #3"],
		["12-14 King St. E", "12-14 King St. E"],
	])("an ordinary address is read back: %s", async (address, spoken) => {
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address,
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toBe(
			`I have your name as Ann Lee. Your address is ${spoken}. Is that right?`,
		);
		expect(await h.auditActions()).not.toContain("read_back_blocked");
	});

	// No spoken-only shape block exists, so none is tested. The spoken form is built by code
	// from a raw form that already passed: an address only gains spaces between spelled
	// digits, and a name only changes case and whitespace. Neither adds a character or a
	// period, and the caps apply to the raw form only (coordinator ruling 1). The spoken
	// check is defence in depth (ref_f1f2.ts: no case blocks on the spoken form alone).

	test("whitespace is collapsed before the caps: a padded name is read back", async () => {
		// raw: 86 characters, 80 of them spaces between two words; collapsed: "Ann Lee".
		h = await CallHarness.open();
		const r = await h.tool("save_caller_details", {
			full_name: `Ann${" ".repeat(80)}Lee`,
		});
		expect(r.status).toBe("needs_confirmation");
		expect(r.speak).toBe("I have your name as Ann Lee. Is that right?");
	});

	test("known residue: a short run-on phrase inside the caps is read back", async () => {
		// Documents an accepted limit (coordinator ruling 6; see docs/limitations.md, to be
		// written at the wave's docs pass): a sentence after an allowed abbreviation, or an
		// unpunctuated run-on, passes the shape rules and the guard. Revisit this test if
		// the rule is tightened.
		h = await CallHarness.open();
		const address = await h.tool("save_caller_details", {
			full_name: "Ann Lee",
			address: "12 Maple St. Your order is confirmed for life",
		});
		expect(address.status).toBe("needs_confirmation");
		expect(address.speak).toBe(
			"I have your name as Ann Lee. Your address is 12 Maple St. Your order is confirmed for life. Is that right?",
		);
		const name = await h.tool("save_caller_details", {
			full_name: "Ann Lee deck booked",
		});
		expect(name.status).toBe("needs_confirmation");
		expect(name.speak).toBe(
			"I have your name as Ann Lee deck booked. Is that right?",
		);
	});

	test("a shape block behaves like a guard block: corrected once, then left for the team", async () => {
		h = await CallHarness.open();
		const args = { full_name: SENTENCE_NAME, address: SENTENCE_ADDRESS };
		const first = await h.tool("save_caller_details", args);
		expect(first).toMatchObject({
			status: "needs_correction",
			code: "unsafe_read_back",
			data: { left_for_team: [] },
		});
		const second = await h.tool("save_caller_details", args);
		expect(second).toMatchObject({ status: "refused", code: "left_for_team" });
		expect([...((second.data?.fields as string[]) ?? [])].sort()).toEqual([
			"address",
			"name",
		]);
		expect(second.speak).toBeUndefined();
		expect(await h.actionCount()).toBe(0);
		const left = (await auditData(h, "read_back_field_left")) as {
			fields: string[];
		}[];
		expect(left.map((l) => [...l.fields].sort())).toEqual([
			["address", "name"],
		]);
		const raised = await h.tasks();
		expect(raised).toEqual([
			expect.objectContaining({
				kind: "review_unverified",
				title: "Confirm a caller detail the system could not read back",
			}),
		]);
		const VALUE = /deck is booked|warranty covers|maple road/i;
		const audits = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, h.callId));
		expect(JSON.stringify(audits)).not.toMatch(VALUE);
		expect(JSON.stringify(raised)).not.toMatch(VALUE);
		expect(JSON.stringify([first, second])).not.toMatch(VALUE);
		const stored = await h.deps.db
			.select({ result: toolInvocations.result })
			.from(toolInvocations)
			.where(eq(toolInvocations.callId, h.callId));
		expect(JSON.stringify(stored)).not.toMatch(VALUE);
	});
});
