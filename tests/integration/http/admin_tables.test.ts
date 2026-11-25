import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { callTurns } from "../../../src/db/schema.js";
import {
	OWNER_WORDS,
	ownerLabel,
} from "../../../src/domain/design/owner_words.js";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";
import { toneOf } from "../../../src/http/admin/tone.js";
import { cssRules, selectorsOf } from "./page_checks.js";
import { type AdminFixture, createAdminFixture, GOOD_AUTH } from "./support.js";

/*
 * Refinement round 1 (2026-11-17): tables size their columns by content type and never
 * break an ordinary word; dates, phones, ids, money and pills never wrap; wide tables
 * merge related columns into two-line cells; at phone width each row is a labelled card
 * with the table roles stated outright; the transcript puts words before metrics;
 * Home says what is open, in words.
 * UI-02 (2026-11-25): every colour comes from a token; the atmosphere is gone; a time in a
 * facts card wraps instead of overrunning it.
 */

let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture({
		locale: { timezone: "America/Toronto", currency: "CAD" },
	});
});
afterAll(async () => {
	await fx.close();
});

/** A stored metric with many decimals, on a call that exists in the fixture. */
beforeAll(async () => {
	await fx.deps.db.insert(callTurns).values({
		callId: fx.simulatedCallId,
		seq: 50,
		role: "assistant",
		kind: "speech",
		text: "Metric exactness check.",
		metrics: {
			heard: "unconfirmed",
			total_ms: 166.48123,
			tool_ms: 0,
			llm_ms: 1.5,
			sum_ms: 0.30000000000000004,
			tiny_ms: 5e-7,
			wait_ms: 22.153041999998095,
			huge: 1e15 + 0.5,
			label: "skipped",
			nested: { a: 1 },
		},
	});
});

const get = async (url: string) =>
	(
		await fx.app.inject({
			method: "GET",
			url,
			headers: { authorization: GOOD_AUTH },
		})
	).body;

const TABLE_PAGES = [
	"/calls",
	"/contacts",
	"/leads",
	"/appointments",
	"/tasks",
	"/products",
	"/offers",
];
const KINDS = [
	"time",
	"id",
	"contact",
	"status",
	"label",
	"name",
	"text",
	"wide",
	"num",
	"flags",
	"code",
];

const plain = (s: string) =>
	s
		.replace(/<[^>]*>/g, "")
		.replace(/\s+/g, " ")
		.trim();

interface Parsed {
	headers: { tag: string; label: string }[];
	rows: { tag: string; cells: { tag: string; open: string }[] }[];
	tableTag: string;
	groups: string[];
}

function tables(body: string): Parsed[] {
	return [...body.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/g)].map((m) => {
		const t = m[0];
		const headers = [...t.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(
			(h) => ({
				tag: h[0].slice(0, h[0].indexOf(">") + 1),
				label: plain(h[1] ?? ""),
			}),
		);
		const body = t.slice(t.indexOf("<tbody"));
		const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map(
			(r) => ({
				tag: r[0].slice(0, r[0].indexOf(">") + 1),
				cells: [...(r[1] ?? "").matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map(
					(c) => ({ tag: c[0], open: c[0].slice(0, c[0].indexOf(">") + 1) }),
				),
			}),
		);
		return {
			headers,
			rows,
			tableTag: t.slice(0, t.indexOf(">") + 1),
			groups: [...t.matchAll(/<(?:thead|tbody)\b[^>]*>/g)].map((g) => g[0]),
		};
	});
}

describe("table semantics survive a display change", () => {
	test("explicit roles, typed columns, every cell labelled with its header", async () => {
		const pages = [
			...TABLE_PAGES,
			`/calls/${fx.callId}`,
			`/contacts/${fx.contactId}`,
		];
		for (const url of pages) {
			const found = tables(await get(url));
			expect(found.length, url).toBeGreaterThan(0);
			for (const t of found) {
				expect(t.tableTag, url).toContain('role="table"');
				for (const g of t.groups) expect(g, url).toContain('role="rowgroup"');
				for (const h of t.headers) {
					expect(h.tag, url).toContain('role="columnheader"');
					const kind = /\sclass="c-([a-z]+)/.exec(h.tag)?.[1] ?? "";
					expect(KINDS, `${url} ${h.tag}`).toContain(kind);
				}
				for (const r of t.rows) {
					expect(r.tag, url).toContain('role="row"');
					expect(r.cells.length, url).toBe(t.headers.length);
					r.cells.forEach((c, i) => {
						expect(c.open, url).toContain('role="cell"');
						expect(c.open, url).toContain(
							`data-label="${t.headers[i]?.label ?? "?"}"`,
						);
					});
				}
			}
		}
	});

	test("the contact-id cell is labelled like every other, still mono and copyable (UR-8)", async () => {
		const [t] = tables(await get("/contacts"));
		const ids = (t?.rows ?? []).map((r) => r.cells[4]?.tag ?? "");
		expect(ids.length).toBeGreaterThan(0);
		for (const tag of ids)
			expect(tag).toMatch(
				/^<td role="cell" data-label="Contact id" class="c-id mono copy">[0-9a-f-]{36}<\/td>$/,
			);
	});
});

describe("columns that breathe", () => {
	test("no list table has more than seven columns", async () => {
		for (const url of TABLE_PAGES) {
			for (const t of tables(await get(url)))
				expect(t.headers.length, url).toBeLessThanOrEqual(7);
		}
	});

	test("leads keep every header label, merged into two-line cells", async () => {
		const [t] = tables(await get("/leads"));
		const labels = (t?.headers ?? []).map((h) => h.label).join(" | ");
		for (const label of [
			"Created",
			"Kind",
			"Status",
			"Contact",
			"Job",
			"Location",
			"Timing",
			"Budget",
			"Details",
			"Marked",
		])
			expect(labels, label).toContain(label);
		const body = await get("/leads");
		expect(body).toContain('<span class="cell-sub">');
	});

	test("tasks give the title the room: title first, body beneath", async () => {
		const [t] = tables(await get("/tasks"));
		const labels = (t?.headers ?? []).map((h) => h.label);
		expect(labels).toContain("What · More");
	});

	const rules = cssRules(STYLESHEET);
	const desktop = rules.filter((r) => r.at === null);
	const declares = (selector: string, needle: RegExp) =>
		desktop.some(
			(r) => selectorsOf(r).includes(selector) && needle.test(r.body),
		);

	test("table cells never use overflow-wrap: anywhere", () => {
		for (const r of rules) {
			if (!selectorsOf(r).some((s) => /(^|[\s>+~,(])td\b/.test(s))) continue;
			expect(r.body, r.selector).not.toMatch(/overflow-wrap:\s*anywhere/);
		}
		expect(declares("td", /overflow-wrap:\s*break-word/)).toBe(true);
	});

	test("free text sits in a clamped box: no ordinary word breaks, a giant one still does", () => {
		const rule = desktop.find((r) => selectorsOf(r).includes(".cell-text"));
		expect(rule?.body).toMatch(/overflow-wrap:\s*break-word/);
		expect(rule?.body).toMatch(/min-width:\s*var\(--cell-min/);
		expect(rule?.body).toMatch(/max-width:\s*var\(--cell-max/);
	});

	test("dates, phones, ids, money, codes and pills never wrap", () => {
		for (const selector of [
			"td.when",
			"td.num",
			"td.mono",
			"td.copy",
			"td.status",
			".pill",
		])
			expect(declares(selector, /white-space:\s*nowrap/), selector).toBe(true);
	});

	test("every column type has its sizing rule", () => {
		for (const kind of KINDS) {
			expect(
				desktop.some((r) =>
					selectorsOf(r).some((s) => s.includes(`.c-${kind}`)),
				),
				kind,
			).toBe(true);
		}
	});
});

const PHONE = "@media (width < 768px)";

describe("phone width: rows become labelled cards", () => {
	const phone = cssRules(STYLESHEET).filter((r) => r.at === PHONE);
	const body = (needle: string) =>
		phone
			.filter((r) => r.selector.includes(needle))
			.map((r) => r.body)
			.join("\n");

	test("each cell shows its label, the header row is hidden visually only", () => {
		expect(body("td[data-label]::before")).toContain(
			"content: attr(data-label)",
		);
		expect(body("thead")).toMatch(/clip-path:\s*inset\(50%\)/);
		expect(body("thead")).not.toMatch(/display:\s*none/);
	});

	test("one card per row, status top right, no scroll inside lists", () => {
		expect(body(".table-panel tr")).toMatch(/display:\s*grid/);
		expect(body("td.status")).toMatch(/grid-row:\s*1/);
		expect(body("td.status")).toMatch(/grid-column:\s*2/);
		expect(body(".table-panel .scroll")).toMatch(/overflow:\s*visible/);
		expect(body(".table-panel table")).toMatch(/min-width:\s*0/);
	});
});

describe("transcript, Home and the look", () => {
	test("in each bubble the words come first and the metrics sit beneath as chips", async () => {
		const body = await get(`/calls/${fx.callId}`);
		const turns = [
			...body.matchAll(
				/<li class="turn [\s\S]*?<\/li>\n?(?=<li class="turn |<\/ol>)/g,
			),
		];
		expect(turns.length).toBeGreaterThan(0);
		for (const [turn] of turns) {
			const head = turn.slice(0, turn.indexOf("</div>"));
			expect(head).not.toContain("confidence");
			expect(head).not.toContain("_ms");
			const chips = turn.indexOf('<ul class="turn-metrics"');
			if (chips >= 0) expect(turn.indexOf("<p>")).toBeLessThan(chips);
		}
		expect(body).toContain('<li class="kv">total_ms 120</li>');
		expect(body).toContain('<li class="kv">confidence 0.91</li>');
	});

	test("Home lists open work in words: no tiles, no map, no turns", async () => {
		const body = await get("/");
		const main = body.slice(body.indexOf("<main"));
		expect(main).toMatch(/<li><a href="\/tasks">[^<]+<\/a> <b>\d+<\/b><\/li>/);
		for (const gone of ["heat", 'class="stat', "turns", "At a glance"])
			expect(main, gone).not.toContain(gone);
	});

	test("every colour comes from a token: no literal outside the token block and the print sheet", () => {
		const rules = cssRules(STYLESHEET).filter(
			(r) => r.at !== "@media print" && r.selector !== ":root",
		);
		expect(rules.length).toBeGreaterThan(50);
		for (const r of rules)
			expect(r.body, r.selector).not.toMatch(
				/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i,
			);
	});

	test("every colour a rule names is a declared token", () => {
		const declared = new Set(
			[...STYLESHEET.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
		);
		for (const m of STYLESHEET.matchAll(/var\((--[a-z0-9-]+)/g))
			expect(declared.has(m[1]), m[1]).toBe(true);
	});

	test("what was removed is gone", () => {
		for (const gone of [
			"hud",
			"--tick",
			"heat",
			"eyebrow",
			"brand-mark",
			"radial-gradient",
			"backdrop-filter",
			"box-shadow: 0 0 12px",
			"text-transform: uppercase",
		])
			expect(STYLESHEET, gone).not.toContain(gone);
		// ".stat" and ".stats" as whole class names; "td.status" is the pill column.
		expect(STYLESHEET).not.toMatch(/\.stats?(?![a-z])/);
		expect(STYLESHEET).not.toMatch(/letter-spacing:\s*0\.(0[4-9]|[1-9])/);
		expect(STYLESHEET).not.toMatch(/box-shadow:\s*(?!none)[^;]*\d+px \d{2,}px/);
	});

	test("a time in a facts card may wrap and its label may shrink", () => {
		const rules = cssRules(STYLESHEET);
		const when = rules
			.filter((r) => selectorsOf(r).some((s) => /dd\.when$/.test(s)))
			.map((r) => r.body)
			.join(";");
		expect(when).not.toMatch(/white-space:\s*nowrap/);
		const grid =
			rules.find((r) => r.at === null && selectorsOf(r).includes("dl.facts"))
				?.body ?? "";
		expect(grid).toMatch(
			/grid-template-columns:\s*minmax\(0, [\d.]+rem\) minmax\(0, 1fr\)/,
		);
	});
});

describe("pill tones and stored values (fix round 1)", () => {
	test("each status pill's tone class follows toneOf (UR-5)", async () => {
		let checked = 0;
		for (const url of [
			...TABLE_PAGES,
			`/calls/${fx.callId}`,
			`/contacts/${fx.contactId}`,
		]) {
			const body = await get(url);
			for (const m of body.matchAll(
				/<span class="pill pill-([a-z]+)([^"]*)">([^<]*)<\/span>/g,
			)) {
				const [, tone, extra, label] = m;
				// Flags, check marks and the deleted tombstone are not status values.
				if (tone === "flag" || (extra ?? "").includes("pill-check")) continue;
				if (
					label === "Unverified" ||
					label === "Cut off" ||
					label === "Inactive"
				)
					continue;
				checked++;
				// A pill shows the owner's word for a stored value; its colour is the value's.
				const stored = [
					(label ?? "").toLowerCase().replaceAll(" ", "_"),
					...Object.keys(OWNER_WORDS).filter(
						(value) => ownerLabel(value) === label,
					),
				];
				expect(label, url).toMatch(/^\p{Lu}/u);
				expect(stored.map(toneOf), `${url}: ${label}`).toContain(tone);
			}
		}
		expect(checked).toBeGreaterThan(3);
		const tasks = await get("/tasks");
		expect(tasks).toContain('<span class="pill pill-copper">Open</span>');
		expect(tasks).toContain('<span class="pill pill-danger">Urgent</span>');
	});

	test("metric values: whole numbers as stored, others to two decimals, trimmed (UR-4 re-ruled)", async () => {
		const body = await get(`/calls/${fx.simulatedCallId}`);
		for (const chip of [
			"total_ms 166.48",
			"tool_ms 0",
			"llm_ms 1.5",
			"sum_ms 0.3",
			"tiny_ms 0",
			"wait_ms 22.15",
			"huge 1000000000000000.5",
		])
			expect(body, chip).toContain(`<li class="kv">${chip}</li>`);
		expect(body).not.toContain("skipped");
		expect(body).not.toContain("nested");
		// BR-5, in the owner's words: what the caller may never have heard is not shown as heard.
		expect(body).toContain("May not have been heard");
		const pinned = await get(`/calls/${fx.callId}`);
		expect(pinned).not.toContain("May not have been heard");
		expect(pinned).toContain('<li class="kv">total_ms 120</li>');
	});
});
