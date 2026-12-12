// Screenshots of every screen in mock mode at an iPhone 15 viewport (393x852, scale 2).
// Usage:
//   EXPO_PUBLIC_GANDALF_MOCK=1 npx expo export --platform web --output-dir /tmp/gweb
//   node scripts/screenshots.mjs /tmp/gweb <out dir>
// Playwright is not a dependency of this package; it must be resolvable from the machine.
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = resolve(process.argv[2] ?? "/tmp/gweb");
const out = resolve(process.argv[3] ?? "screenshots");
mkdirSync(out, { recursive: true });

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".ttf": "font/ttf", ".png": "image/png", ".ico": "image/x-icon" };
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
const problems = [];

async function session(colorScheme) {
	const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, colorScheme, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	page.on("pageerror", (e) => problems.push(`${colorScheme}: ${e.message}`));
	page.on("console", (m) => {
		if (m.type() === "error") problems.push(`${colorScheme} console: ${m.text()}`);
	});
	return { ctx, page };
}

async function settle(page, ms = 900) {
	await page.waitForLoadState("networkidle").catch(() => {});
	await page.waitForTimeout(ms);
}

async function shot(page, name, scrolled = false) {
	if (scrolled) {
		// Screens scroll inside the app, not the page: scroll the biggest scroller to its end.
		await page.evaluate(() => {
			const els = [...document.querySelectorAll("div")].filter((d) => {
				const o = getComputedStyle(d).overflowY;
				return (o === "auto" || o === "scroll") && d.scrollHeight > d.clientHeight + 4;
			});
			els.sort((a, b) => b.clientHeight - a.clientHeight);
			if (els[0]) els[0].scrollTop = els[0].scrollHeight;
		});
		await page.waitForTimeout(400);
	}
	const path = join(out, `${name}.png`);
	await page.screenshot({ path });
	console.log(path);
}

async function open(page, path, ms) {
	await page.goto(`${base}${path}`);
	await settle(page, ms);
}

for (const scheme of ["light", "dark"]) {
	const p = scheme === "light" ? "" : "dark-";
	const { ctx, page } = await session(scheme);

	await open(page, "/", 1500);
	await shot(page, `${p}01-today`);
	if (scheme === "light") await shot(page, `${p}01-today-end`, true);

	await open(page, "/inbox");
	await shot(page, `${p}02-inbox`);

	await open(page, "/thread/c_raman");
	await shot(page, `${p}03-thread`);
	if (scheme === "light") await shot(page, `${p}03-thread-end`, true);

	await open(page, "/approve");
	await shot(page, `${p}04-approve`);

	if (scheme === "light") {
		// Approve one without Face ID (the supplier order) and show the result.
		await page.getByTestId("approve-ap3").click();
		await settle(page, 900);
		await shot(page, `${p}04b-approve-after`);
	}

	await open(page, "/ask");
	await shot(page, `${p}05-ask`);
	if (scheme === "light") {
		await page.getByTestId("ask-input").fill("Who owes me money?");
		await page.getByTestId("ask-send").click();
		await page.waitForTimeout(2300);
		await shot(page, `${p}05b-ask-running`);
		await page.waitForTimeout(3000);
		await shot(page, `${p}05c-ask-answer`);
		await page.getByTestId("ask-voice").click();
		await page.waitForTimeout(400);
		await shot(page, `${p}05d-ask-voice-note`);
		await page.getByTestId("stop-everything").click();
		await page.waitForTimeout(700);
		await shot(page, `${p}05e-stop-everything-sheet`);
	}

	await open(page, "/more");
	await shot(page, `${p}06-more`);

	await open(page, "/jobs");
	await shot(page, `${p}07-jobs`);

	await open(page, "/jobs/j_okafor");
	await shot(page, `${p}08-job`);
	if (scheme === "light") await shot(page, `${p}08-job-end`, true);

	await open(page, "/money");
	await shot(page, `${p}09-money`);

	await open(page, "/stock");
	await shot(page, `${p}10-stock`);

	await open(page, "/automations");
	await shot(page, `${p}11-automations`);

	await open(page, "/settings", 1300);
	await shot(page, `${p}12-settings`);
	if (scheme === "light") await shot(page, `${p}12-settings-end`, true);

	// Unpair (practice computer only) to reach the pairing screen.
	await page.getByTestId("unpair").click();
	await page.waitForTimeout(600);
	if (scheme === "light") await shot(page, `${p}12b-unpair-sheet`);
	await page.getByTestId("confirm-sheet-yes").click();
	await settle(page, 1000);
	await shot(page, `${p}13-pair`);
	await page.getByTestId("pair-type").click();
	await page.waitForTimeout(400);
	await shot(page, `${p}13b-pair-type`);

	await ctx.close();
}

await browser.close();
server.close();
if (problems.length) {
	console.log(`\n${problems.length} page problems:`);
	for (const x of [...new Set(problems)]) console.log(` - ${x}`);
}
