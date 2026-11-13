// Task 4 fix round 2 (task-4-brief.md, "Task 4 amendment after the re-review, round 2"):
// a field refused twice is dropped and left for the team, so a false refusal loses an
// ordinary detail. These are the ordinary details the re-review found refused (G1 to G3)
// and the tidying that makes them read back cleanly (G2).
// - G1: the street-number exemption compares the guard's bare-digit `raw` with the
//   leading digit run of the trimmed fragment (/^\d+/), not the first whitespace token.
// - G2: full_name and address are tidied once (NFC, trim; one pair of surrounding quotes;
//   one trailing period or comma after a letter, mark or digit; a curly, modifier or
//   backtick apostrophe between letters becomes "'"), and the tidied string is what is
//   screened, read back and stored.
// - G3: "&" is allowed; name abbreviations gain Prof, Rev, Mx, Mme; address abbreviations
//   gain Conc, Con, Twp, Int; a comma in a name only directly before Jr or Sr; the name
//   cap is 6 words.
// Exact speaks are today's buildCallerDetailsReadBack output for the tidied value,
// computed with the scratchpad reference ref_g.ts (never in the repository).
import { afterEach, describe, expect, test } from "vitest";
import { CallHarness } from "./harness.js";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

type Field = "full_name" | "address" | "email";

/** Proposes one detail (with the name "Ann Lee" beside an address or email). */
async function propose(field: Field, value: string) {
	h = await CallHarness.open();
	const args =
		field === "full_name"
			? { full_name: value }
			: { full_name: "Ann Lee", [field]: value };
	return h.tool("save_caller_details", args);
}

/** The read-back is spoken as `speak` and the stored proposal holds `stored`. */
async function expectReadBack(
	field: Field,
	value: string,
	stored: string,
	speak: string,
): Promise<void> {
	const r = await propose(field, value);
	expect(r.status).toBe("needs_confirmation");
	expect(r.speak).toBe(speak);
	expect(await h.auditActions()).not.toContain("read_back_blocked");
	const row = await h.actionRow(String(r.data?.confirmation_id));
	expect(row.readBack).toBe(speak.replace(/ Is that right\?$/, ""));
	expect((row.payload as Record<string, unknown>)[field]).toBe(stored);
}

const withAddress = (spoken: string) =>
	`I have your name as Ann Lee. Your address is ${spoken}. Is that right?`;
const withEmail = (spoken: string) =>
	`I have your name as Ann Lee. Your email is ${spoken}. Is that right?`;
const asName = (name: string) => `I have your name as ${name}. Is that right?`;

describe("ordinary details are read back (fix round 2)", () => {
	// G1. The guard reports the leading digits as a no-price money "100" / "300" / "500" /
	// "905" / "123" / "416" (ref_g.ts); each equals the fragment's leading digit run.
	test.each([
		["100A King St", "100A King St"],
		["100B-2 King St", "100B-2 King St"],
		["100-102 King St", "100-102 King St"],
		["300/302 Maple Road", "300/302 Maple Road"],
		// formatAddressForSpeech spells the run of four digits after the hyphen
		["500-1200 Bay St", "500-1 2 0 0 Bay St"],
	])(
		"G1: an address led by a street number with a suffix or range: %s",
		async (address, spoken) => {
			await expectReadBack("address", address, address, withAddress(spoken));
		},
	);

	test.each([
		["905roofing@gmail.com", "9 0 5 r o o f i n g at gmail dot com"],
		["123john@gmail.com", "1 2 3 j o h n at gmail dot com"],
		["416.builder@gmail.com", "4 1 6 dot b u i l d e r at gmail dot com"],
	])("G1: an email led by digits: %s", async (email, spoken) => {
		await expectReadBack("email", email, email, withEmail(spoken));
	});

	// G2. The read-back and the stored proposal hold the tidied value.
	test.each([
		[
			"address",
			"12 Maple Road.",
			"12 Maple Road",
			withAddress("12 Maple Road"),
		],
		["full_name", "Ann Lee.", "Ann Lee", asName("Ann Lee")],
		[
			"address",
			'"12 Maple Road"',
			"12 Maple Road",
			withAddress("12 Maple Road"),
		],
		["full_name", "“Ann Lee”", "Ann Lee", asName("Ann Lee")],
		[
			"address",
			"12 Maple Road,",
			"12 Maple Road",
			withAddress("12 Maple Road"),
		],
		["full_name", "O’Neil", "O'Neil", asName("O'Neil")],
		["full_name", "O`Neil", "O'Neil", asName("O'Neil")],
		// one trailing period after a letter is removed, so "Jr.." is never spoken; the
		// stored name is "Ana Lima Jr" (G2 as written) and the read-back says "Jr."
		["full_name", "Ana Lima Jr.", "Ana Lima Jr", asName("Ana Lima Jr")],
	] as const)(
		"G2: %s %s is tidied once",
		async (field, value, stored, speak) => {
			await expectReadBack(field, value, stored, speak);
			expect(speak).not.toContain("..");
		},
	);

	test.each([
		// tidying removes the final period only; "Road." is still a period after an
		// unlisted word
		"12 Maple Road. Your order is confirmed.",
		// only ONE trailing period is removed, and only after a letter, mark or digit: the
		// last "." follows a ".", so nothing is removed and "Road." still fails
		"12 Maple Road..",
	])(
		"G2: tidying does not rescue an inner sentence break: %s",
		async (address) => {
			const r = await propose("address", address);
			expect(r).toMatchObject({
				status: "needs_correction",
				code: "unsafe_read_back",
				data: { fields: ["address"], left_for_team: [] },
			});
			expect(r.speak).toBeUndefined();
			expect(await h.actionCount()).toBe(0);
		},
	);

	// G3. Realistic names and addresses the shape rules must accept.
	test.each([
		[
			"address",
			"Main St & King St",
			"Main St & King St",
			withAddress("Main St & King St"),
		],
		["full_name", "Ann & Bob Lee", "Ann & Bob Lee", asName("Ann & Bob Lee")],
		["full_name", "Prof. Ana Lima", "Prof. Ana Lima", asName("Prof. Ana Lima")],
		["full_name", "Rev. Ana Lima", "Rev. Ana Lima", asName("Rev. Ana Lima")],
		["full_name", "Mx. Sam Lee", "Mx. Sam Lee", asName("Mx. Sam Lee")],
		["full_name", "Mme. Ana Lima", "Mme. Ana Lima", asName("Mme. Ana Lima")],
		["address", "Conc. 3, RR 2", "Conc. 3, RR 2", withAddress("Conc. 3, RR 2")],
		["address", "Twp. Rd. 12", "Twp. Rd. 12", withAddress("Twp. Rd. 12")],
		// a comma directly before Jr; the trailing period is tidied away (G2)
		["full_name", "Ana Lima, Jr.", "Ana Lima, Jr", asName("Ana Lima, Jr")],
		[
			"full_name",
			"Maria de los Ángeles García López",
			"Maria de los Ángeles García López",
			asName("Maria de los Ángeles García López"),
		],
	] as const)("G3: %s %s is read back", async (field, value, stored, speak) => {
		await expectReadBack(field, value, stored, speak);
	});
});
