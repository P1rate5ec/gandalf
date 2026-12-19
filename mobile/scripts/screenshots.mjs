// Screenshots of every screen in mock mode at an iPhone 15 viewport (393x852, scale 2).
// Usage:
//   EXPO_PUBLIC_GANDALF_MOCK=1 npx expo export --platform web --output-dir /tmp/gweb
//   node scripts/screenshots.mjs /tmp/gweb <out dir>
// Playwright is not a dependency of this package; it must be resolvable from the machine.
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = resolve(process.argv[2] ?? "/tmp/gweb");
const out = resolve(process.argv[3] ?? "screenshots");
mkdirSync(out, { recursive: true });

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

const U = (n) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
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

/** Moves inside the app without reloading it (a reload forgets what the web preview kept in memory). */
async function go(page, path, ms = 1200) {
	await page.evaluate((to) => {
		history.pushState({}, "", to);
		dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
	}, path);
	await page.waitForTimeout(ms);
}

/** The mock computer stops (or starts) answering, as when the phone loses the connection. */
async function offline(page, on) {
	await page.evaluate((v) => {
		globalThis.__gandalfMockOffline = v;
	}, on);
}

async function open(page, path, ms) {
	await page.goto(`${base}${path}`);
	await settle(page, ms);
}

for (const scheme of ["light", "dark"]) {
	const p = scheme === "light" ? "" : "dark-";
	const { ctx, page } = await session(scheme);

	// Home: the conversation the app opens on (D-170).
	await open(page, "/", 1500);
	await shot(page, `${p}00-home`);
	await shot(page, `${p}00-home-end`, true);
	await page.getByTestId("open-drawer").click();
	await page.waitForTimeout(700);
	await shot(page, `${p}00b-drawer`);
	if (scheme === "light") await shot(page, `${p}00b-drawer-end`, true);
	await page.getByTestId("drawer-close").click();
	await page.waitForTimeout(500);
	await page.getByTestId("composer-plus").click();
	await page.waitForTimeout(600);
	await shot(page, `${p}00c-plus-menu`);
	await open(page, "/", 1500);
	await page.getByTestId("chip-check-day").click();
	await page.waitForTimeout(1700);
	await shot(page, `${p}00d-home-running`);
	await page.waitForTimeout(3500);
	await shot(page, `${p}00e-home-answer`);
	if (scheme === "light") {
		await page.getByTestId("ask-input").fill("Who owes me money?");
		await page.waitForTimeout(200);
		await shot(page, `${p}00f-home-typing`);
		await page.getByTestId("open-drawer").click();
		await page.waitForTimeout(700);
		await shot(page, `${p}00g-drawer-with-chat`);
		await page.getByTestId("drawer-close").click();
		await page.waitForTimeout(400);
	}

	await open(page, "/today", 1500);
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
		// Approve the automatic message: the web preview has no Face ID, so the practice sheet stands in.
		await page.getByTestId(`approve-follow_up:${U(804)}`).click();
		await page.waitForTimeout(700);
		await shot(page, `${p}04c-approve-faceid-practice`);
		await page.getByTestId("confirm-sheet-yes").click();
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
	if (scheme === "light") await shot(page, `${p}06-more-end`, true);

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

	await open(page, "/routines");
	await shot(page, `${p}11b-routines`);
	await open(page, "/connections");
	await shot(page, `${p}11c-connections`);
	await open(page, "/style");
	await shot(page, `${p}11d-style`);

	await open(page, "/settings", 1300);
	await shot(page, `${p}12-settings`);
	if (scheme === "light") await shot(page, `${p}12-settings-end`, true);

	// --- v2 places ---------------------------------------------------------------------
	await open(page, "/calls");
	await shot(page, `${p}14-calls`);
	await open(page, `/calls/${U(501)}`);
	await shot(page, `${p}15-call`);
	if (scheme === "light") await shot(page, `${p}15-call-end`, true);

	await open(page, "/contacts");
	await shot(page, `${p}16-contacts`);
	await open(page, "/contacts/c_raman");
	await shot(page, `${p}17-contact`);
	if (scheme === "light") {
		await page.getByTestId("contact-message").click();
		await page.waitForTimeout(600);
		await page.getByTestId("compose-body").fill("Running ten minutes late, see you at 1:40.");
		await shot(page, `${p}17b-contact-compose`);
		await page.getByTestId("compose-save").click();
		await settle(page, 800);
		await shot(page, `${p}17c-contact-drafted`);
	}

	await open(page, "/leads");
	await shot(page, `${p}18-leads`);
	await open(page, "/appointments");
	await shot(page, `${p}19-visits`);
	await open(page, "/tasks");
	await shot(page, `${p}20-tasks`);
	await open(page, "/unanswered");
	await shot(page, `${p}21-unanswered`);
	await open(page, "/alerts");
	await shot(page, `${p}22-alerts`);

	await open(page, "/estimates");
	await shot(page, `${p}23-estimates`);
	await open(page, `/estimates/${U(203)}`);
	await shot(page, `${p}24-estimate`);
	if (scheme === "light") {
		await shot(page, `${p}24-estimate-end`, true);
		await open(page, `/estimates/${U(203)}`);
		await page.getByTestId("estimate-approve").click();
		await page.waitForTimeout(700);
		await shot(page, `${p}24b-estimate-confirm`);
	}

	await open(page, "/invoices");
	await shot(page, `${p}25-invoices`);
	await open(page, `/invoices/${U(100)}`);
	await shot(page, `${p}26-invoice`);
	if (scheme === "light") {
		await shot(page, `${p}26-invoice-end`, true);
		await open(page, `/invoices/${U(100)}`);
		await page.getByTestId("invoice-pay").click();
		await page.waitForTimeout(700);
		await shot(page, `${p}26b-invoice-payment`);
		await page.getByTestId("pay-next").click();
		await page.waitForTimeout(800);
		await shot(page, `${p}26c-invoice-payment-confirm`);
		await page.getByTestId("confirm-sheet-yes").click();
		await page.waitForTimeout(800);
		await shot(page, `${p}26d-invoice-faceid-practice`);
		await page.getByTestId("confirm-sheet-yes").click();
		await settle(page, 900);
		await shot(page, `${p}26e-invoice-paid`);
	}

	await open(page, `/stock/${U(1101)}`);
	await shot(page, `${p}27-stock-item`);
	if (scheme === "light") await shot(page, `${p}27-stock-item-end`, true);
	await open(page, "/stock/intake");
	await shot(page, `${p}28-stock-intake`);
	await open(page, "/stock/requests");
	await shot(page, `${p}29-stock-requests`);
	if (scheme === "light") {
		// Approved holds, with when they end and Let it go.
		await page.getByTestId("requests-view-approved").click();
		await settle(page, 700);
		await shot(page, `${p}29b-stock-holds`);
		// A job's photo form after picking a photo is not reachable without a file chooser; the job
		// screen's end shows the photos (fetched with the header) and the add buttons.
	}

	if (scheme === "light") {
		// The thread's draft: edit, send, drop.
		await open(page, "/thread/c_raman");
		await shot(page, `${p}30-thread-draft`, true);
		await page.getByTestId(`edit-${U(801)}`).click();
		await page.waitForTimeout(700);
		await shot(page, `${p}30b-thread-edit`);
		// Ask shows the assistant's question; automations can be tried.
		await open(page, "/ask");
		await shot(page, `${p}31-ask-question`);
		await open(page, "/automations");
		await page.getByTestId("try-8").click();
		await settle(page, 900);
		await shot(page, `${p}32-automation-tried`);
	}

	// --- lane field (D-168): offline in the field --------------------------------------------
	// Seen once while connected, then the computer stops answering: the phone shows what it kept.
	await open(page, "/", 1500);
	await go(page, "/tasks");
	await go(page, "/jobs/j_okafor");
	if (scheme === "light") {
		await page.getByTestId("job-note-input").fill("Hinges for the pantry door: 6 pairs, satin nickel.");
		await page.getByTestId("job-note-save").click();
		await page.waitForTimeout(800);
		await shot(page, `${p}40-field-job-notes`);
	}
	await offline(page, true);
	await go(page, "/");
	await shot(page, `${p}41-field-offline-today`);
	await go(page, "/jobs/j_okafor");
	if (scheme === "light") {
		await page.getByTestId("job-note-input").fill("Back door sticks, plane it before the painters come.");
		await page.getByTestId("job-note-save").click();
		await page.waitForTimeout(800);
	}
	await shot(page, `${p}42-field-job-offline`);
	if (scheme === "light") {
		await go(page, "/tasks");
		await page.getByTestId(`close-${U(602)}`).click();
		await page.waitForTimeout(800);
		await shot(page, `${p}43-field-task-queued`);
		await go(page, "/queue");
		await shot(page, `${p}44-field-waiting-list`);
	}
	await offline(page, false);

	// Unpair (practice computer only) to reach the pairing screen.
	await open(page, "/settings", 1300);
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
