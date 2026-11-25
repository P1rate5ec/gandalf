import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	COLOR_TOKENS,
	colorOf,
	FIXED_TOKENS,
	tokensCss,
} from "../../../src/domain/design/tokens.js";

const SOURCE = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../src/domain/design/tokens.ts",
);

describe("design tokens (UI-02)", () => {
	test("the values are the ones read from Astryx", () => {
		expect(Object.keys(COLOR_TOKENS)).toHaveLength(31);
		expect(COLOR_TOKENS["--color-background-surface"]).toEqual([
			"#ffffff",
			"#262626",
		]);
		expect(COLOR_TOKENS["--color-text-secondary"]).toEqual([
			"#474747",
			"#9e9e9e",
		]);
		expect(COLOR_TOKENS["--color-on-error-muted"]).toEqual([
			"#76000c",
			"#ffaea7",
		]);
		expect(FIXED_TOKENS).toMatchObject({
			"--radius-inner": "4px",
			"--radius-element": "8px",
			"--radius-container": "12px",
			"--size-element-lg": "36px",
			"--duration-fast": "125ms",
		});
		expect(colorOf("--color-accent", "light")).toBe("#1b1b1b");
		expect(colorOf("--color-accent", "dark")).toBe("#f1f1f1");
	});

	test("every colour is a six or eight digit hex in both themes", () => {
		for (const [name, pair] of Object.entries(COLOR_TOKENS))
			for (const value of pair)
				expect(value, name).toMatch(/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i);
	});

	test("light and dark follow the device; without light-dark() the light page stands", () => {
		const parts = tokensCss().split(
			"@supports (color: light-dark(#000, #fff))",
		);
		expect(parts).toHaveLength(2);
		const [plain = "", upgraded = ""] = parts;
		expect(plain).toContain("color-scheme: light;");
		expect(plain).toContain("--color-text-primary: #000000;");
		expect(plain).not.toContain("light-dark(");
		expect(upgraded).toContain("color-scheme: light dark;");
		expect(upgraded).toContain(
			"--color-text-primary: light-dark(#000000, #ffffff);",
		);
		for (const name of Object.keys(COLOR_TOKENS)) {
			expect(plain, name).toContain(`${name}:`);
			expect(upgraded, name).toContain(`${name}: light-dark(`);
		}
	});

	test("type is bigger on a touch screen and a phone", () => {
		const css = tokensCss();
		const touch = css.slice(
			css.indexOf("@media (pointer: coarse), (width < 768px)"),
		);
		expect(touch).toContain("--font-size-base: 1rem;");
		expect(FIXED_TOKENS["--font-size-base"]).toBe("0.875rem");
	});

	test("the source file carries the licence notice", () => {
		const source = readFileSync(SOURCE, "utf8").replace(/\s*\n\s*\*\s*/g, " ");
		for (const line of [
			"MIT License",
			"Copyright (c) 2026 Meta Platforms, Inc.",
			"Permission is hereby granted, free of charge, to any person obtaining a copy of this software",
			"The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
			'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND',
			"packages/core/src/theme/tokens.stylex.ts",
			"packages/themes/neutral/src/neutralTheme.ts",
			"4b3cf13712669ee7962713ee224db76015922de8",
		])
			expect(source).toContain(line);
	});
});
