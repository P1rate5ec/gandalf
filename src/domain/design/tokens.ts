/*
 * The design tokens of the owner's pages, light and dark. The values are copied from Astryx
 * 0.7.18, commit 4b3cf13712669ee7962713ee224db76015922de8:
 * - colours and the 125 ms motion: packages/themes/neutral/src/neutralTheme.ts (stops resolved
 *   through packages/themes/neutral/src/neutralPaletteRefs.generated.ts);
 * - spacing, sizes, radii, focus, fonts and easing: packages/core/src/theme/tokens.stylex.ts.
 * Computed, not copied: the touch type sizes (the neutral touch rule: base 16, ratio 1.1736).
 * Ours: --control-border (--color-border-emphasized is too faint for a field's edge).
 * No shadow is taken. Nothing here imports anything.
 *
 * MIT License
 *
 * Copyright (c) 2026 Meta Platforms, Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this
 * software and associated documentation files (the "Software"), to deal in the Software
 * without restriction, including without limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons
 * to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
 * PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE
 * FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

export type Theme = "light" | "dark";

/** Each colour as [light, dark]. */
export const COLOR_TOKENS = {
	"--color-background-body": ["#f1f1f1", "#1b1b1b"],
	"--color-background-surface": ["#ffffff", "#262626"],
	"--color-background-card": ["#ffffff", "#1b1b1b"],
	"--color-background-gray": ["#e2e2e2", "#303030"],
	"--color-accent": ["#1b1b1b", "#f1f1f1"],
	"--color-on-accent": ["#ffffff", "#111111"],
	"--color-accent-muted": ["#d4d4d4", "#474747"],
	"--color-overlay-hover": ["#0000000D", "#ffffff0D"],
	"--color-overlay-pressed": ["#0000001A", "#ffffff1A"],
	"--color-text-primary": ["#000000", "#ffffff"],
	"--color-text-secondary": ["#474747", "#9e9e9e"],
	"--color-text-disabled": ["#919191", "#525252"],
	"--color-text-accent": ["#1b1b1b", "#f1f1f1"],
	"--color-text-gray": ["#1b1b1b", "#d4d4d4"],
	"--color-text-info": ["#0067ce", "#a1caff"],
	"--color-text-success": ["#2f7d33", "#90ca90"],
	"--color-text-warning": ["#836700", "#eec448"],
	"--color-text-error": ["#c0262c", "#ffaea7"],
	"--color-info-muted": ["#b9d7ff", "#88bcff3D"],
	"--color-success-muted": ["#bce0bb", "#90ca903D"],
	"--color-warning-muted": ["#fae19e", "#e2b6233D"],
	"--color-error-muted": ["#ffc4be", "#ff98903D"],
	"--color-on-info-muted": ["#003978", "#a1caff"],
	"--color-on-success-muted": ["#00490b", "#90ca90"],
	"--color-on-warning-muted": ["#4b3900", "#eec448"],
	"--color-on-error-muted": ["#76000c", "#ffaea7"],
	"--color-error": ["#c9303a", "#ff705d"],
	"--color-on-error": ["#ffffff", "#111111"],
	"--color-icon-secondary": ["#6a6a6a", "#9e9e9e"],
	"--color-border": ["#00000014", "#ffffff1A"],
	"--color-border-emphasized": ["#d4d4d4", "#525252"],
} as const satisfies Readonly<
	Record<`--color-${string}`, readonly [light: string, dark: string]>
>;

export type ColorToken = keyof typeof COLOR_TOKENS;

/** What does not change with the theme. */
export const FIXED_TOKENS: Readonly<Record<string, string>> = {
	"--spacing-1": "0.25rem",
	"--spacing-2": "0.5rem",
	"--spacing-3": "0.75rem",
	"--spacing-4": "1rem",
	"--spacing-5": "1.25rem",
	"--spacing-6": "1.5rem",
	"--spacing-8": "2rem",
	"--spacing-10": "2.5rem",
	"--spacing-11": "2.75rem",
	"--spacing-12": "3rem",
	"--size-element-lg": "36px",
	"--border-width": "1px",
	"--radius-inner": "4px",
	"--radius-element": "8px",
	"--radius-container": "12px",
	"--radius-full": "9999px",
	"--focus-outline-width": "2px",
	"--focus-outline-offset": "3px",
	"--font-family-body":
		'-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
	"--font-family-code": '"SF Mono", Monaco, Consolas, monospace',
	"--font-size-sm": "0.75rem",
	"--font-size-base": "0.875rem",
	"--font-size-lg": "1.0625rem",
	"--font-size-xl": "1.25rem",
	"--font-size-2xl": "1.5rem",
	"--font-weight-normal": "400",
	"--font-weight-medium": "500",
	"--font-weight-semibold": "600",
	"--font-weight-bold": "700",
	"--text-body-leading": "1.4286",
	"--text-heading-1-leading": "1.3333",
	"--text-heading-2-leading": "1.4",
	"--duration-fast": "125ms",
	"--ease-standard": "cubic-bezier(0.24, 1, 0.4, 1)",
	"--control-border": "var(--color-icon-secondary)",
};

/** Type on a touch screen or a phone: 16 px body, so a field never zooms the page. */
const TOUCH_TOKENS: Readonly<Record<string, string>> = {
	"--font-size-sm": "0.875rem",
	"--font-size-base": "1rem",
	"--font-size-lg": "1.1875rem",
	"--font-size-xl": "1.375rem",
	"--font-size-2xl": "1.625rem",
};

export function colorOf(token: ColorToken, theme: Theme): string {
	return COLOR_TOKENS[token][theme === "light" ? 0 : 1];
}

const lines = (entries: readonly (readonly [string, string])[]): string =>
	entries.map(([name, value]) => `  ${name}: ${value};`).join("\n");

/**
 * The token block. A browser without `light-dark()` (Safari before 17.5) keeps the plain light
 * values; every other follows the device.
 */
export function tokensCss(): string {
	const colors = Object.entries(COLOR_TOKENS);
	return `
:root {
  color-scheme: light;
${lines(colors.map(([name, [light]]) => [name, light] as const))}
${lines(Object.entries(FIXED_TOKENS))}
}
@media (pointer: coarse), (width < 768px) {
  :root {
${lines(Object.entries(TOUCH_TOKENS))}
  }
}
@supports (color: light-dark(#000, #fff)) {
  :root {
    color-scheme: light dark;
${lines(colors.map(([name, [light, dark]]) => [name, `light-dark(${light}, ${dark})`] as const))}
  }
}
`;
}
