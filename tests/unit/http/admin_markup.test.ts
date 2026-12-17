import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	actorClass,
	kindClass,
	roleClass,
} from "../../../src/http/admin/classes.js";
import { col, stack, table } from "../../../src/http/admin/components.js";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";

/*
 * Fix round 1 after the review of 7fac5b5 (2026-11-17): class names never come from a
 * database value (UR-6); a two-line cell with both values missing shows one dash (polish
 * a); the shipped stylesheet carries no comments (UR-9).
 */

const ADMIN = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../src/http/admin",
);

describe("class names come from constant tables (UR-6)", () => {
	test("each stored value maps to its own class; anything else is the neutral default", () => {
		expect(roleClass("caller")).toBe("turn-caller");
		expect(roleClass("assistant")).toBe("turn-assistant");
		expect(roleClass("system")).toBe("turn-system");
		expect(kindClass("speech")).toBe("kind-speech");
		expect(kindClass("dtmf")).toBe("kind-dtmf");
		expect(kindClass("silence")).toBe("kind-silence");
		expect(kindClass("event")).toBe("kind-event");
		expect(actorClass("receptionist")).toBe("tl-receptionist");
		expect(actorClass("owner")).toBe("tl-owner");
		expect(actorClass("admin")).toBe("tl-admin");
		expect(actorClass("system")).toBe("tl-system");
		for (const odd of [
			"",
			"x y",
			'"><b>',
			"constructor",
			"__proto__",
			"toString",
		]) {
			expect(roleClass(odd)).toBe("turn-other");
			expect(kindClass(odd)).toBe("kind-other");
			expect(actorClass(odd)).toBe("tl-other");
		}
	});

	test("no class attribute in the page code interpolates a record's field", () => {
		const allowed = [
			/^(?:name|tone|extra|cls|r\.cls|c\.kind)$/,
			/^(?:roleClass\(t\.role\)|kindClass\(t\.kind\)|actorClass\(a\.actorType\))$/,
			/^[\w.]+ \? "[^"]*" : ""$/,
		];
		const files = readdirSync(ADMIN).filter((f) => f.endsWith(".ts"));
		let seen = 0;
		for (const file of files) {
			const source = readFileSync(join(ADMIN, file), "utf8");
			for (const attr of source.matchAll(/class="[^"]*"/g)) {
				for (const m of attr[0].matchAll(/\$\{([^}]*)\}/g)) {
					seen++;
					const expr = m[1] ?? "";
					expect(
						allowed.some((re) => re.test(expr)),
						`${file}: ${expr}`,
					).toBe(true);
				}
			}
		}
		expect(seen).toBeGreaterThan(0);
	});
});

describe("two-line cells (polish a)", () => {
	test("both values missing: one muted dash", () => {
		expect(stack("-", "-").value).toBe('<span class="cell-sub">-</span>');
	});

	test("one value present: both lines, the dash kept for the missing one", () => {
		expect(stack("Pat", "-").value).toBe(
			'<span class="cell-main">Pat</span><span class="cell-sub">-</span>',
		);
		expect(stack("-", "Toronto").value).toBe(
			'<span class="cell-main">-</span><span class="cell-sub">Toronto</span>',
		);
	});
});

describe("the shipped stylesheet (UR-9)", () => {
	test("carries no comments", () => {
		expect(STYLESHEET).not.toContain("/*");
		expect(STYLESHEET).not.toContain("*/");
	});
});

describe("a column with no visible heading (e2e walk, axe empty-table-header)", () => {
	test("its header still names it for screen readers, hidden from sight", () => {
		const out = table(
			"Payments recorded",
			[col("Amount", "num"), col("", "label")],
			[{ cells: ["$10.00", "Take it back"] }],
		).value;
		const headers = [...out.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(
			(m) => m[1] ?? "",
		);
		expect(headers).toHaveLength(2);
		for (const inner of headers)
			expect(inner.replace(/<[^>]+>/g, "").trim()).not.toBe("");
		expect(headers[1]).toBe('<span class="th-hidden">Actions</span>');
		expect(STYLESHEET).toMatch(/\.th-hidden\s*\{[^}]*clip-path: inset\(50%\)/);
	});
});
