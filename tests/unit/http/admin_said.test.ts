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
];
/** Names that are not a field: what they hold is said beside each. */
const SAID_NAMES: Readonly<Record<string, string>> = {
	answer: "the answer somebody proposed",
	category: "a category of goods, as it was typed",
	now: "the answer the receptionist gives today",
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
	const call = new RegExp(
		`(?<![\\w.])${name}\\(((?:[^()]|\\([^()]*\\))*)\\)`,
		"g",
	);
	return sources.flatMap(([file, source]) =>
		[...source.matchAll(call)]
			.filter((m) => !source.slice(0, m.index).endsWith("function "))
			.map((m) => ({ file, arg: (m[1] ?? "").trim() })),
	);
}

const isSaid = (arg: string): boolean =>
	arg.split("??").every((part) => {
		const one = part.trim();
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
		const uses = [...given("label"), ...given("statusPill")];
		expect(uses.length).toBeGreaterThan(40);
		const own = new Set(SAID.filter((f) => f !== "label" && f !== "summary"));
		expect(
			uses.filter((use) => own.has(/\.(\w+)$/.exec(use.arg)?.[1] ?? "")),
		).toEqual([]);
	});
});
