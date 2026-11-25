import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { OWNER_CSS, ownerPage } from "../../../src/owner/http/page.js";
import { OWNER_JS } from "../../../src/owner/http/page_script.js";
import { cssRules } from "../../integration/http/page_checks.js";

const bodyOf = (selector: string): string =>
	cssRules(OWNER_CSS)
		.filter((r) => r.selector === selector)
		.map((r) => r.body)
		.join(" ");

describe("the owner's page on the shared tokens (UI-02)", () => {
	test("the sheet is the shared one, on tokens only, and the page is light and dark", () => {
		expect(OWNER_CSS).toContain(
			"--color-text-primary: light-dark(#000000, #ffffff);",
		);
		expect(cssRules(OWNER_CSS).length).toBeGreaterThan(30);
		for (const r of cssRules(OWNER_CSS).filter((r) => r.selector !== ":root"))
			expect(r.body, r.selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
		expect(OWNER_CSS).not.toMatch(/gradient|url\(|@import|\/\*/);
		expect(ownerPage()).toContain(
			'<meta name="color-scheme" content="light dark">',
		);
		expect(ownerPage()).not.toMatch(/<style|\sstyle=/);
	});

	test("every id the script uses is still on the page", () => {
		const ids = new Set(
			[...OWNER_JS.matchAll(/\$\("([a-z]+)"\)/g)].map((m) => m[1]),
		);
		expect(ids.size).toBeGreaterThan(10);
		for (const id of ids) expect(ownerPage(), id).toContain(`id="${id}"`);
	});

	test("STOP is the full width and outlined in the error colour; Approve is filled, Refuse is not", () => {
		const stop = bodyOf("#stop");
		expect(stop).toMatch(/width:\s*100%/);
		expect(stop).toMatch(/min-height:\s*var\(--spacing-1[0-9]\)/);
		expect(stop).toMatch(/border[^;]*:[^;]*var\(--color-error\)/);
		expect(stop).toMatch(/[^-]color:\s*var\(--color-text-error\)/);
		expect(bodyOf(".card button")).toMatch(
			/background:\s*var\(--color-accent\)/,
		);
		expect(bodyOf(".card button.quiet")).toMatch(
			/background:\s*(transparent|var\(--color-background-surface\))/,
		);
	});

	test("every token it names is defined", () => {
		for (const [, name] of OWNER_CSS.matchAll(/var\((--[a-z0-9-]+)/g))
			expect(OWNER_CSS, name).toContain(`${name}:`);
	});

	test("the two owner surfaces do not import each other", () => {
		expect(readFileSync("src/owner/http/page.ts", "utf8")).not.toContain(
			"http/admin",
		);
	});
});
