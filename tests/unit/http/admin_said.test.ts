import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/*
 * `said` keeps a person's own words, or a record's, apart from the page's: the words check
 * leaves them out (review M-8). So program text in it would never be checked. These are the
 * fields that hold such words; a new one is added here only when a person can write it.
 */

const SAID: readonly string[] = [
	// what a caller, a customer, a buyer or a supplier said or wrote
	"addressText",
	"budget_text",
	"caller_words",
	"job_type",
	"location_text",
	"purpose",
	"said",
	"text",
	"timing_text",
	"words",
	"contact_name",
	// a message's address as stored (outbound_messages.to_address, or the contact's stored name)
	"to",
	// a contact's name as stored on the record (contacts.full_name)
	"recipient_name",
	// a product's name as stored on its record (products.name)
	"product",
	// a question of a kind a caller named (a service, a place, a product)
	"label",
	// what the owner wrote, or an assistant wrote for him, kept as a record
	"body",
	"category",
	"condition",
	"email",
	"location",
	"measurements",
	"provenance",
	"unit",
	"caption",
	"counterDraft",
	"description",
	"details",
	"final_text",
	"items",
	"notes",
	"ownerWords",
	"owner_words",
	"request",
	"summary",
	"title",
	// an announcement's subject, as the owner typed it (announcements.subject)
	"subject",
	// a routine's instruction as the owner said it, and what the assistant answered on a run (D-156)
	"instruction",
	"result",
	// a prepared draft's exact words as stored and hashed for the yes (connection_drafts.payload, D-157)
	"payload",
	// the owner's own website (D-164): the words on a page, the page's address, a page read, and the
	// value made from those words, shown for his Accept
	"quote",
	"source_url",
	"url",
	"shown",
	// the name on the contact a live call is matched to, as stored (contacts.full_name, D-165)
	"contact",
	// on an estimate link (D-166): the name the customer typed to accept, the question they asked,
	// and the owner's terms the customer agrees to (estimates.terms)
	"signer_name",
	"question",
	"terms",
	// a Google review's words and the reply on Google, as the reviewer and the owner wrote them (D-167)
	"comment",
];
/** Names that are not a field: what they hold is said beside each. */
const SAID_NAMES: Readonly<Record<string, string>> = {
	answer: "the answer somebody proposed",
	category: "a category of goods, as it was typed",
	now: "the answer the receptionist gives today",
	parts: "the parts of a proposed value, as stored",
	topic: "a topic, as somebody named it",
	name: "a person's name as stored on the contact (a full name or a first name)",
	title: "a stock item's title",
	value:
		"a field of a proposal read off a photo, or an answer that is one text",
	"titles.get(r.task_id)": "what the owner asked",
};

const DIR = new URL("../../../src/http/admin/", import.meta.url);
const sources = readdirSync(DIR)
	.filter((f) => f.endsWith(".ts"))
	.map((f) => [f, readFileSync(new URL(f, DIR), "utf8")] as const);

/** What each call of `name` is given. */
function given(name: string): { file: string; arg: string }[] {
	return sources.flatMap(([file, source]) =>
		[...source.matchAll(new RegExp(`(?<![\\w.])${name}\\(`, "g"))]
			.filter((m) => !source.slice(0, m.index).endsWith("function "))
			.map((m) => ({ file, arg: argOf(source, m.index + m[0].length) })),
	);
}

/** The text up to the bracket that closes the one before `start`. */
function argOf(source: string, start: number): string {
	let open = 1;
	let end = start;
	while (end < source.length && open > 0) {
		if (source[end] === "(") open++;
		if (source[end] === ")") open--;
		end++;
	}
	return source.slice(start, end - 1).trim();
}

/** What puts a stored name in our words or changes a case. */
const REWRITES = [
	"label",
	"statusPill",
	"words",
	"sentenceCase",
	"ownerLabel",
	"ownerSentence",
	"ownerWords",
	"toOwner",
];

/** A field only a person or a record fills, anywhere in an argument. `label` is also the name of a
 * question the program asked; a test of the page tells the kinds apart. */
const PERSONS = new RegExp(
	`(?:\\??\\.(?:${SAID.filter((f) => f !== "label").join("|")})|(?<![\\w.])(?:caller_words|counterDraft|contact_name))\\b(?!\\()`,
);
const isPersons = (arg: string): boolean =>
	PERSONS.test(arg.replace(/"[^"]*"/g, '""'));

/** What changes nothing in a person's words but each card number, which becomes the fixed
 * mark (m-1): what it is given is what is checked. */
const UNCHANGED = /^withoutCardNumbers\((.*)\)$/s;

const isSaid = (arg: string): boolean =>
	arg.split("??").every((part) => {
		const one = part.trim().replace(UNCHANGED, "$1").trim();
		if (Object.hasOwn(SAID_NAMES, one)) return true;
		if (one === "caller_words") return true;
		const field = /^[\w]+(?:\??\.\w+)*\??\.(\w+)$/.exec(one)?.[1];
		return field !== undefined && SAID.includes(field);
	});

describe("a person's own words are the only ones set apart", () => {
	test("every use of said holds a field a person or a record wrote", () => {
		const uses = given("said");
		expect(uses.length).toBeGreaterThan(40);
		expect(uses.filter((use) => !isSaid(use.arg))).toEqual([]);
	});

	test("the mark is written in one place", () => {
		const marked = sources.flatMap(([file, source]) =>
			[...source.matchAll(/class="[^"]*\bsaid\b/g)].map(() => file),
		);
		expect(marked).toEqual(["components.ts"]);
	});

	test("the check can fail", () => {
		for (const bad of [
			'"3 turns in the session"',
			'session.allow.join(", ")',
			"session.allow",
			"p.valueJson",
			"JSON.stringify(row.rules)",
			"jobName(job)",
			"row.status",
			"row.title ?? row.status",
		])
			expect(isSaid(bad), bad).toBe(false);
		for (const good of ["t.text", "item.title ?? item.ownerWords", "now"])
			expect(isSaid(good), good).toBe(true);
	});

	test("the computer's page sets nothing apart: all of it is the program's", () => {
		const desk = sources.find(([file]) => file === "view_desk.ts")?.[1] ?? "";
		expect(desk).not.toMatch(/\bsaid\b/);
		const proposals = sources.find(([f]) => f === "view_unanswered.ts")?.[1];
		expect(proposals).not.toMatch(/said\(p\.valueJson\)/);
	});

	test("sentence case is for the program's own names, never for a person's words", () => {
		const uses = REWRITES.flatMap(given);
		expect(uses.length).toBeGreaterThan(60);
		expect(uses.filter((use) => isPersons(use.arg))).toEqual([]);
		// Given by name, a rewriter sees what no argument shows: one list, of our own actions.
		const passed = sources.flatMap(([file, source]) =>
			[
				...source.matchAll(
					new RegExp(`[(,] ?(?:${REWRITES.join("|")})\\)`, "g"),
				),
			].map(
				(m) =>
					`${file}: ${source.slice(0, m.index).split("\n").at(-1)?.trim().slice(-24)}`,
			),
		);
		expect(passed).toEqual([
			expect.stringMatching(/^view_desk\.ts: .*session\.allow\.map$/),
		]);
	});

	test("that check can fail (R-3)", () => {
		for (const bad of [
			'lead.category ?? ""',
			'a.purpose ?? ""',
			"t.text",
			"item.summary",
			"words(item.summary)",
			"lead.description ?? caller_words",
			["`about $", "{row.title}`"].join(""),
		])
			expect(isPersons(bad), bad).toBe(true);
		for (const good of [
			"row.status",
			"text(p.kind)",
			"words(row.kind)",
			'"row.title"',
		])
			expect(isPersons(good), good).toBe(false);
	});
});
