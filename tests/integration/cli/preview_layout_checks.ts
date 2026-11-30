import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import { callPage } from "../../../src/http/admin/view_call.js";
import { OWNER_CSS, ownerPage } from "../../../src/owner/http/page.js";
import type { CallView } from "../../../src/services/inspection.js";
import {
	type Chrome,
	chromeIsInstalled,
	openHeadlessChrome,
} from "../../support/headless_chrome.js";

/*
 * The pages as a browser lays them out (UI-02): widths, overruns, contrast as computed, control
 * sizes, real Tab presses. One headless Chrome for the file; skipped where Chrome is missing.
 */

const WIDTHS = [320, 390, 1440] as const;
const THEMES = ["light", "dark"] as const;
type Width = (typeof WIDTHS)[number];

/** What every probe shares: which elements a person can see, and how one is named. */
const COMMON = `
const seen = (e) => {
	if (!e.checkVisibility({ visibilityProperty: true })) return false;
	const r = e.getBoundingClientRect();
	if (r.width <= 1 || r.height <= 1) return false;
	for (let n = e; n; n = n.parentElement) if (getComputedStyle(n).clipPath !== "none") return false;
	return true;
};
const label = (e) => e.tagName.toLowerCase() + (e.className && typeof e.className === "string" ? "." + e.className : "") + " " + (e.getAttribute("aria-label") || e.textContent || e.value || "").trim().replace(/\\s+/g, " ").slice(0, 40);
`;

const POKING_OUT = `(() => { ${COMMON}
const scrolls = (e) => { for (let n = e.parentElement; n; n = n.parentElement) if (["auto", "scroll"].includes(getComputedStyle(n).overflowX) && n.tagName !== "HTML" && n.tagName !== "BODY") return true; return false; };
return [...document.querySelectorAll("body *")].filter((e) => seen(e) && !e.classList.contains("skip") && !scrolls(e)).filter((e) => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1; }).map(label).slice(0, 10);
})()`;

const OVERRUN =
	"[...document.querySelectorAll('dl.facts dd')].filter((d) => d.scrollWidth > d.clientWidth + 1).map((d) => d.textContent.slice(0, 40))";

const LOW_CONTRAST = `(() => { ${COMMON}
const parse = (c) => { const m = /^rgba?\\(([^)]+)\\)$/.exec(c); if (!m) throw new Error("colour " + c); const [r, g, b, a] = m[1].split(/[ ,\\/]+/).map(Number); return { r, g, b, a: a === undefined ? 1 : a }; };
const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
const lum = ({ r, g, b }) => { const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const behind = (e) => { const all = []; for (let n = e; n; n = n.parentElement) all.push(parse(getComputedStyle(n).backgroundColor)); let base = matchMedia("(prefers-color-scheme: dark)").matches ? { r: 18, g: 18, b: 18, a: 1 } : { r: 255, g: 255, b: 255, a: 1 }; for (const c of all.reverse()) base = over(c, base); return base; };
const ratio = (e, colour) => { const bg = behind(e); const fg = over(parse(colour), bg); const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const out = [];
for (const e of document.querySelectorAll("body *")) {
	if (e.disabled || !seen(e)) continue;
	const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== "");
	const colours = [];
	if (own || (e.value && e.tagName === "INPUT")) colours.push(getComputedStyle(e).color);
	if (e.placeholder) colours.push(getComputedStyle(e, "::placeholder").color);
	for (const c of colours) { const r = ratio(e, c); if (r < 4.5) out.push(r.toFixed(2) + " " + label(e)); }
}
return out.slice(0, 10);
})()`;

const shortControls = (min: number): string => `(() => { ${COMMON}
return [...document.querySelectorAll(".rail a, .bar a, .tabs a, .back a, button, .btn, summary, input:not([type=hidden]), select, textarea")].filter(seen).filter((e) => e.getBoundingClientRect().height < ${min} - 0.5).map((e) => e.getBoundingClientRect().height + " " + label(e)).slice(0, 10);
})()`;

/** How each empty card looks, and those that only repeat the page's own name. */
const EMPTY_CARDS = `(() => { ${COMMON}
const h1 = (document.querySelector("h1")?.textContent || "").trim();
return [...document.querySelectorAll(".empty")].filter(seen).map((e) => {
	const s = getComputedStyle(e), mark = e.querySelector(".empty-mark"), title = e.querySelector(".empty-title");
	const repeats = title && seen(title) && title.textContent.trim() === h1;
	return [s.textAlign, s.justifyItems, s.paddingTop, s.paddingLeft, mark && seen(mark) ? "icon" : "no icon", repeats ? "repeats " + h1 : "ok"].join(" ");
});
})()`;

/** Cards and hints that touch the card, the form or the row of links above them. */
const TOUCHING = `(() => { ${COMMON}
return [...document.querySelectorAll(".panel, .desk-card, .note, .hint, details.more")].filter(seen).filter((e) => {
	const above = e.previousElementSibling;
	return above && seen(above) && above.matches(".panel, .desk-card, .note, .block, .page-links, form") && e.getBoundingClientRect().left < above.getBoundingClientRect().right && e.getBoundingClientRect().top >= above.getBoundingClientRect().bottom - 1 && e.getBoundingClientRect().top - above.getBoundingClientRect().bottom < 4;
}).map(label).slice(0, 10);
})()`;

const TEXT_SEEN = `(() => { ${COMMON} return [...document.querySelectorAll("body *")].filter(seen).length; })()`;

const FOCUSABLE_COUNT = `(() => { ${COMMON}
return [...document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex='0']")].filter((e) => !e.disabled && e.checkVisibility({ visibilityProperty: true })).length;
})()`;

const FOCUSED = `(() => { ${COMMON}
const e = document.activeElement;
if (!e || e === document.body || e === document.documentElement) return null;
if (!window.__order) window.__order = [];
const first = window.__order.length > 0 && window.__order[0] === e;
window.__order.push(e);
const s = getComputedStyle(e), r = e.getBoundingClientRect(), bar = document.querySelector(".bar");
const top = bar && bar.checkVisibility() ? bar.getBoundingClientRect().top : innerHeight;
return { first, label: label(e).replace(/^\\S+ /, ""), outline: s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth), hiddenByBar: !(bar && bar.contains(e)) && Math.min(r.bottom, r.top + 44) > top + 1 };
})()`;

interface Stop {
	first: boolean;
	label: string;
	outline: number;
	hiddenByBar: boolean;
}

/** Presses Tab until the focus leaves the page or returns to where it began. */
async function tabThrough(chrome: Chrome): Promise<Stop[]> {
	const walked: Stop[] = [];
	await chrome.evaluate("window.__order = []; window.scrollTo(0, 0)");
	for (let i = 0; i < 600; i++) {
		for (const type of ["rawKeyDown", "keyUp"])
			await chrome.send("Input.dispatchKeyEvent", {
				type,
				key: "Tab",
				code: "Tab",
				windowsVirtualKeyCode: 9,
			});
		const at = await chrome.evaluate<Stop | null>(FOCUSED);
		if (at === null || at.first) return walked;
		walked.push(at);
	}
	throw new Error("the focus never came round");
}

const LONG = "W".repeat(600);
const HOSTILE = `${LONG} ‮gnol‬`;

/** A call whose every free text is one 600-letter word and a direction override. */
function hostileCall(): string {
	const at = new Date("2030-01-08T15:00:00.000Z");
	const view = {
		call: {
			id: "c",
			direction: "inbound",
			provider: "simulator",
			fromE164: `+1${"5".repeat(60)}`,
			toE164: null,
			startedAt: at,
			endedAt: at,
			endReason: "caller_hangup",
			aiDisclosedAt: at,
			recordingConsent: "not_asked",
			recordingEnabled: false,
			summary: HOSTILE,
			contactId: "00000000-0000-4000-8000-000000000001",
			isSeeded: true,
			isSimulated: true,
			urgent: true,
		},
		contact_name: HOSTILE,
		// F-01: lines no note could be this long, laid out all the same.
		note: {
			state: "note",
			labels: ["Test call", "Example", LONG],
			lines: [HOSTILE, `Booked ${LONG}`, "Nothing for you to do."],
		},
		turns: ["caller", "assistant", "caller"].map((role, i) => ({
			id: `t${i}`,
			seq: i + 1,
			role,
			kind: "speech",
			text: HOSTILE,
			sttConfidence: 0.9,
			wasInterrupted: i === 1,
			metrics: { total_ms: 1.5, heard: i === 1 ? "unconfirmed" : "x" },
			at,
		})),
		tool_invocations: [
			{ createdAt: at, toolName: LONG, status: "ok", toolCallId: LONG },
		],
		consents: [],
		audit_events: [
			{
				at,
				action: LONG,
				actorType: "system",
				entityType: LONG,
				entityId: LONG,
			},
		],
	} as unknown as CallView;
	return callPage(
		view,
		createFormatter({ locale: {} } as never, new ManualClock(at)),
	).value;
}

/** The owner's page as it looks when it is working: its own markup, filled as the script fills it. */
function ownerSample(): string {
	const card = `<div class="card"><p>The booker wants to book a visit tomorrow at 10:00</p><pre>book_appointment {"when":"tomorrow 10:00","note":"${LONG.slice(0, 200)}"}</pre><p class="hint">SHA-256 ${"a1".repeat(32)}</p><div class="row"><button>Approve</button><button class="quiet">Refuse</button></div></div><div class="card"><p>The booker asks: which day suits you?</p><form><input aria-label="Your answer"><button>Answer</button></form></div>`;
	return ownerPage()
		.replace(/<script[\s\S]*?<\/script>/, "")
		.replace(
			/<link rel="stylesheet"[^>]*>/,
			() => `<style>${OWNER_CSS}</style>`,
		)
		.replaceAll(" disabled", "")
		.replace('data-state="locked"', 'data-state="listening"')
		.replace(
			"Open this page from the link the test drive gives you.",
			"Listening",
		)
		.replace('<p class="empty">Nothing is waiting.</p>', () => card)
		.replace(
			'<ul id="drivers" aria-label="What is on"></ul>',
			'<ul id="drivers" aria-label="What is on"><li><b>Files </b><span class="on">on</span> - a folder of this computer</li><li><b>Calendar </b><span class="simulated">simulated</span> - nothing leaves</li><li><b>Mail </b><span class="off">off</span> - not set up</li></ul>',
		)
		.replace(
			'<ol id="log"></ol>',
			'<ol id="log"><li class="you"><b>You</b>Book the Patels for tomorrow morning</li><li><b>Assistant</b>I will ask the booker and come back to you.</li></ol>',
		)
		.replace(
			'<ol id="steps"></ol>',
			`<ol id="steps"><li><b>The booker · find_slots </b>-> 10:00, 11:30</li><li><b>The booker · book_appointment </b>${LONG}</li></ol>`,
		)
		.replace('<small id="task"></small>', '<small id="task">running</small>')
		.replace(
			'<p id="agents" class="hint"></p>',
			'<p id="agents" class="hint">The booker: running</p>',
		)
		.replace('<span id="model"></span>', '<span id="model">a model</span>');
}

interface Seen {
	scroll: Record<Width, number>;
	poking: Record<Width, string[]>;
	overrun: Record<Width, string[]>;
	contrast: Record<390 | 1440, Record<(typeof THEMES)[number], string[]>>;
	empty: string[];
	touching: string[];
	short: Record<390 | 1440, string[]>;
	elements: number;
}

export function defineLayoutChecks(dir: () => string): void {
	describe.skipIf(!chromeIsInstalled())(
		"the pages as Chrome lays them out",
		() => {
			let chrome: Chrome;
			let extra = "";
			const seen = new Map<string, Seen>();

			const set = async (width: number, theme: string) => {
				await chrome.send("Emulation.setDeviceMetricsOverride", {
					width,
					height: width < 768 ? 844 : 900,
					deviceScaleFactor: 1,
					mobile: false,
				});
				await chrome.send("Emulation.setEmulatedMedia", {
					features: [
						{ name: "prefers-color-scheme", value: theme },
						{ name: "prefers-reduced-motion", value: "reduce" },
					],
				});
				// Two frames: the new size and colours are laid out before anything is measured.
				await chrome.evaluate(
					"new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))",
				);
			};
			const openAll = () =>
				chrome.evaluate(
					"document.querySelectorAll('details').forEach((d) => { d.open = true; })",
				);
			const shots = process.env.UI_SHOTS;
			const shoot = async (name: string, width: number, theme: string) => {
				if (shots === undefined || shots === "") return;
				mkdirSync(shots, { recursive: true });
				const png = (await chrome.send("Page.captureScreenshot", {
					format: "png",
				})) as { data: string };
				writeFileSync(
					join(shots, `${name.replace(/\.html$/, "")}-${width}-${theme}.png`),
					Buffer.from(png.data, "base64"),
				);
			};

			beforeAll(async () => {
				extra = await mkdtemp(join(tmpdir(), "nick-layout-"));
				writeFileSync(join(extra, "hostile-call.html"), hostileCall());
				writeFileSync(join(extra, "owner.html"), ownerSample());
				chrome = await openHeadlessChrome();
				await chrome.send("Emulation.setFocusEmulationEnabled", {
					enabled: true,
				});
				const pages = [
					...readdirSync(dir())
						.filter((f) => f.endsWith(".html"))
						.map((f) => join(dir(), f)),
					join(extra, "hostile-call.html"),
					join(extra, "owner.html"),
				];
				for (const path of pages) {
					const name = path.slice(path.lastIndexOf("/") + 1);
					await set(390, "light");
					await chrome.open(path);
					if (shots)
						for (const width of [390, 1440])
							for (const theme of THEMES) {
								await set(width, theme);
								await shoot(name, width, theme);
							}
					await openAll();
					const got: Seen = {
						scroll: { 320: 0, 390: 0, 1440: 0 },
						poking: { 320: [], 390: [], 1440: [] },
						overrun: { 320: [], 390: [], 1440: [] },
						contrast: {
							390: { light: [], dark: [] },
							1440: { light: [], dark: [] },
						},
						empty: [],
						touching: [],
						short: { 390: [], 1440: [] },
						elements: 0,
					};
					const contrast = async (
						width: 390 | 1440,
						theme: (typeof THEMES)[number],
					) => {
						got.contrast[width][theme] =
							await chrome.evaluate<string[]>(LOW_CONTRAST);
					};
					for (const width of WIDTHS) {
						await set(width, "light");
						if (width !== 320) await contrast(width, "light");
						got.scroll[width] = await chrome.evaluate<number>(
							"document.documentElement.scrollWidth",
						);
						got.poking[width] = await chrome.evaluate<string[]>(POKING_OUT);
						got.overrun[width] = await chrome.evaluate<string[]>(OVERRUN);
						if (width !== 320)
							got.short[width] = await chrome.evaluate<string[]>(
								shortControls(width === 390 ? 44 : 36),
							);
					}
					for (const width of [1440, 390] as const) {
						await set(width, "dark");
						await contrast(width, "dark");
					}
					got.empty = await chrome.evaluate<string[]>(EMPTY_CARDS);
					got.touching = await chrome.evaluate<string[]>(TOUCHING);
					got.elements = await chrome.evaluate<number>(TEXT_SEEN);
					seen.set(name, got);
				}
			}, 180_000);

			afterAll(async () => {
				await chrome?.close();
				if (extra !== "") await rm(extra, { recursive: true, force: true });
			});

			test("every page was laid out, and the probes can fail", async () => {
				expect(seen.size).toBeGreaterThan(40);
				for (const [name, got] of seen)
					expect(got.elements, name).toBeGreaterThan(20);
				const bad = join(extra, "bad.html");
				writeFileSync(
					bad,
					`<!doctype html><body style="background:#fff;margin:0"><main><h1>x</h1><div class="panel empty"><p class="empty-title" style="margin:0">x</p></div><div class="panel">y</div><form>a</form><p class="hint" style="margin:0">z</p><p style="color:#999">faint</p><p style="width:900px">wide</p><button style="height:20px">x</button><dl class="facts"><dd style="width:20px;white-space:nowrap">2030-01-08 10:00 EST</dd></dl></main></body>`,
				);
				await set(390, "light");
				await chrome.open(bad);
				expect(
					await chrome.evaluate<number>("document.documentElement.scrollWidth"),
				).toBeGreaterThan(390);
				expect(await chrome.evaluate<string[]>(POKING_OUT)).not.toEqual([]);
				expect(await chrome.evaluate<string[]>(OVERRUN)).not.toEqual([]);
				expect(await chrome.evaluate<string[]>(LOW_CONTRAST)).not.toEqual([]);
				expect(await chrome.evaluate<string[]>(TOUCHING)).toHaveLength(2);
				expect(await chrome.evaluate<string[]>(EMPTY_CARDS)).toEqual([
					expect.stringContaining("repeats x"),
				]);
				expect(await chrome.evaluate<string[]>(shortControls(44))).not.toEqual(
					[],
				);
			});

			test("no sideways scroll at 320, 390, 1440 and nothing pokes out", () => {
				for (const [name, got] of seen)
					for (const width of WIDTHS) {
						expect
							.soft(got.scroll[width], `${name} ${width}`)
							.toBeLessThanOrEqual(width);
						expect.soft(got.poking[width], `${name} ${width}`).toEqual([]);
					}
			});

			test("a value in a facts card never overruns it", () => {
				for (const [name, got] of seen)
					for (const width of WIDTHS)
						expect.soft(got.overrun[width], `${name} ${width}`).toEqual([]);
			});

			test("text is 4.5:1 as computed, on a phone and a desk, light and dark", () => {
				for (const [name, got] of seen)
					for (const width of [390, 1440] as const)
						for (const theme of THEMES)
							expect
								.soft(got.contrast[width][theme], `${name} ${width} ${theme}`)
								.toEqual([]);
			});

			test("an empty list looks one way, does not repeat the page's name, and no card touches another", () => {
				const looks = new Set([...seen.values()].flatMap((got) => got.empty));
				expect([...looks]).toHaveLength(1);
				expect([...looks][0]).toMatch(/^(?:left|start) .* no icon ok$/);
				for (const [name, got] of seen)
					expect.soft(got.touching, name).toEqual([]);
			});

			test("a printed call holds its Details, opened or not", async () => {
				await set(1440, "light");
				await chrome.open(join(dir(), "call-1.html"));
				const shown = `(() => { const e = document.querySelector("details.more dl.facts"); return e.checkVisibility({ contentVisibilityAuto: true }) && e.getBoundingClientRect().height > 50; })()`;
				expect(await chrome.evaluate<boolean>(shown)).toBe(false);
				await chrome.send("Emulation.setEmulatedMedia", { media: "print" });
				// The media change reaches the page a frame or so later on a loaded machine.
				await expect
					.poll(() => chrome.evaluate<boolean>(shown), { timeout: 5000 })
					.toBe(true);
				await chrome.send("Emulation.setEmulatedMedia", { media: "" });
			});

			test("controls are 44 px at 390 and 36 px at 1440", () => {
				for (const [name, got] of seen)
					for (const width of [390, 1440] as const)
						expect.soft(got.short[width], `${name} ${width}`).toEqual([]);
			});

			test("Tab reaches every control, the focus shows, and the bar hides none", async () => {
				for (const [name, width] of [
					["index.html", 390],
					["call-1.html", 390],
					["follow-ups.html", 390],
					["more.html", 390],
					["index.html", 1440],
				] as const) {
					await set(width, "light");
					await chrome.open(join(dir(), name));
					const walked = await tabThrough(chrome);
					expect(walked[0]?.label, name).toBe("Skip to content");
					expect(walked.length, name).toBe(
						await chrome.evaluate<number>(FOCUSABLE_COUNT),
					);
					expect(
						walked.filter((w) => w.outline < 2 || w.hiddenByBar),
						name,
					).toEqual([]);
				}
			}, 120_000);
		},
	);
}
