// Scrolling frame times on the Expo web export (D-172). Not run in CI: it needs Chromium and a build.
// A proxy for the phone, not a phone: it measures the same React tree in desktop Chromium with the CPU
// slowed 4x (Chrome DevTools throttling), so compare before and after, not against device fps.
//
// Usage:
//   EXPO_OFFLINE=1 EXPO_PUBLIC_GANDALF_MOCK=1 npx expo export --platform web --output-dir /tmp/gweb
//   NODE_PATH=/opt/node-tools/node_modules node scripts/scroll-perf.mjs /tmp/gweb [out.json] [rows] [runs]
// Playwright is not a dependency of this package; it must be resolvable from the machine (never
// install browsers for this).
import { createReadStream, existsSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = resolve(process.argv[2] ?? "/tmp/gweb");
const outFile = process.argv[3] ? resolve(process.argv[3]) : null;
const ROWS = Number(process.argv[4] ?? 300);
const RUNS = Number(process.argv[5] ?? 3);
const THROTTLE = 4;
/** Pixels per frame while scrolling: about 2,400 px a second at 60 fps, a brisk flick. */
const STEP = 40;
const SCROLL_MS = 5000;
const BUDGET_MS = 1000 / 60;

const TYPES = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".ttf": "font/ttf",
	".png": "image/png",
	".ico": "image/x-icon",
};
const server = createServer((req, res) => {
	const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
	let file = join(root, path);
	if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, "index.html");
	res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
	createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, colorScheme: "dark" });
await ctx.addInitScript((n) => {
	globalThis.__gandalfMockRows = n;
}, ROWS);
const page = await ctx.newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(e.message));
const cdp = await ctx.newCDPSession(page);

async function throttle(rate) {
	await cdp.send("Emulation.setCPUThrottlingRate", { rate });
}

function stats(deltas) {
	const s = [...deltas].sort((a, b) => a - b);
	const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
	const over = deltas.filter((d) => d > BUDGET_MS + 0.5).length;
	return {
		frames: deltas.length,
		p50: +q(0.5).toFixed(1),
		p95: +q(0.95).toFixed(1),
		max: +(s[s.length - 1] ?? 0).toFixed(1),
		overPct: +((100 * over) / Math.max(1, deltas.length)).toFixed(1),
	};
}

/**
 * Scrolls the biggest scroller down, one step a frame, and returns every frame's length, how far it
 * got and how many frames it could not move because the list had not drawn more rows yet (on the web
 * the scroller ends where the drawn rows end; on a phone that would show as blank space).
 */
async function scrollFrames() {
	return page.evaluate(
		({ step, ms }) =>
			new Promise((done) => {
				const els = [...document.querySelectorAll("div")].filter((d) => {
					const o = getComputedStyle(d).overflowY;
					return (o === "auto" || o === "scroll") && d.scrollHeight > d.clientHeight + 4;
				});
				els.sort((a, b) => b.clientHeight - a.clientHeight);
				const el = els[0];
				if (!el) return done({ deltas: [], height: 0, reached: 0, stuck: 0 });
				el.scrollTop = 0;
				const deltas = [];
				let last = performance.now();
				const start = last;
				let stuck = 0;
				let prevTop = 0;
				const frame = (now) => {
					deltas.push(now - last);
					last = now;
					if (now - start > ms) return done({ deltas: deltas.slice(1), height: el.scrollHeight, reached: Math.round(el.scrollTop), stuck });
					if (deltas.length > 1 && el.scrollTop === prevTop) stuck += 1;
					prevTop = el.scrollTop;
					el.scrollTop += step;
					requestAnimationFrame(frame);
				};
				requestAnimationFrame(frame);
			}),
		{ step: STEP, ms: SCROLL_MS },
	);
}

/** Frame lengths while typing in Home's composer. */
async function typingFrames(words) {
	await page.evaluate(() => {
		globalThis.__frames = [];
		let last = performance.now();
		globalThis.__frameStop = false;
		const f = (now) => {
			globalThis.__frames.push(now - last);
			last = now;
			if (!globalThis.__frameStop) requestAnimationFrame(f);
		};
		requestAnimationFrame(f);
	});
	await page.getByTestId("ask-input").pressSequentially(words, { delay: 60 });
	return page.evaluate(() => {
		globalThis.__frameStop = true;
		return globalThis.__frames.slice(1);
	});
}

const results = {};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
function merge(runs) {
	const keys = ["p50", "p95", "max", "overPct", "frames"];
	return Object.fromEntries(keys.map((k) => [k, median(runs.map((r) => r[k]))]));
}

for (const [name, path] of [
	["Inbox", "/inbox"],
	["Jobs", "/jobs"],
	["Contacts", "/contacts"],
	["Calls", "/calls"],
	["Today", "/today"],
]) {
	const runs = [];
	let height = 0;
	const reached = [];
	const stuck = [];
	for (let i = 0; i < RUNS; i++) {
		await throttle(1);
		await page.goto(`${base}${path}`);
		await page.waitForLoadState("networkidle").catch(() => {});
		await page.waitForTimeout(1500);
		await throttle(THROTTLE);
		const r = await scrollFrames();
		height = r.height;
		reached.push(r.reached);
		stuck.push(r.stuck);
		runs.push(stats(r.deltas));
	}
	results[name] = { scroll: merge(runs), reachedPx: median(reached), stuckFrames: median(stuck), contentHeight: height, runs };
	console.log(name.padEnd(9), "scroll", JSON.stringify(results[name].scroll), "reached", median(reached), "stuck", median(stuck));
}

// Home: a conversation of a few questions, then typing in the composer.
{
	await throttle(1);
	await page.goto(`${base}/`);
	await page.waitForLoadState("networkidle").catch(() => {});
	await page.waitForTimeout(1500);
	for (let i = 0; i < 6; i++) {
		await page.getByTestId("ask-input").fill(`What does my day look like, part ${i + 1}?`);
		await page.getByTestId("ask-send").click();
		await page
			.getByTestId("ask-steps")
			.waitFor({ state: "detached", timeout: 30_000 })
			.catch(() => {});
		await page.waitForTimeout(300);
	}
	const runs = [];
	for (let i = 0; i < RUNS; i++) {
		await page.getByTestId("ask-input").fill("");
		await throttle(THROTTLE);
		runs.push(stats(await typingFrames("Who owes me money this week")));
		await throttle(1);
	}
	await throttle(THROTTLE);
	const sr = await scrollFrames();
	await throttle(1);
	results.Home = { typing: merge(runs), scroll: stats(sr.deltas), reachedPx: sr.reached, contentHeight: sr.height, runs };
	console.log("Home".padEnd(9), "typing", JSON.stringify(results.Home.typing), "scroll", JSON.stringify(results.Home.scroll));
}

await browser.close();
server.close();
const report = { at: new Date().toISOString(), rows: ROWS, runs: RUNS, cpuThrottle: THROTTLE, stepPx: STEP, scrollMs: SCROLL_MS, results, problems };
if (outFile) writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
if (problems.length > 0) {
	console.error(`${problems.length} page errors:\n${problems.slice(0, 10).join("\n")}`);
	process.exitCode = 1;
}
