// Draws Gandalf's own app mark (a wizard's hat with a lantern-amber spark, in the app's pine green
// and paper colours) as SVG, and renders every PNG the app needs with Chromium (Playwright).
// Original artwork, made here; nothing copied. Usage: node scripts/icons.mjs
// Playwright is not a dependency of this package; it must be resolvable from the machine.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const assets = resolve(dirname(fileURLToPath(import.meta.url)), "..", "assets");

const PINE = "#1E5E4E";
const PINE_DEEP = "#164638";
const PAPER = "#F5F2EA";
const AMBER = "#F2B544";

/** The mark alone, on a 1024 grid, centred; `ink` for the hat, `spark` for the star and band. */
function mark(ink, spark, band = spark, cut = false) {
	const hat =
		"M300 700 C 395 590 452 452 520 300 C 548 236 586 186 640 168 C 690 152 742 170 770 206 C 726 200 690 214 668 246 C 640 290 640 360 660 440 C 684 540 712 630 724 700 Z";
	const big = "M528 410 C 535 452 548 465 590 472 C 548 479 535 492 528 534 C 521 492 508 479 466 472 C 508 465 521 452 528 410 Z";
	const small = "M626 528 C 629 546 635 552 653 555 C 635 558 629 564 626 582 C 623 564 617 558 599 555 C 617 552 623 546 626 528 Z";
	// Moved down 40 so the mark (hat tip to brim) sits in the optical centre.
	if (cut) {
		// One colour: the band and sparks are cut out of the hat (Android's themed icon).
		return `<g transform="translate(0 40)">
	<defs><mask id="cut"><rect width="1024" height="1024" fill="#fff"/><rect x="250" y="612" width="520" height="46" fill="#000"/><path d="${big}" fill="#000"/><path d="${small}" fill="#000"/></mask></defs>
	<g mask="url(#cut)"><path d="${hat}" fill="${ink}"/></g>
	<rect x="214" y="690" width="596" height="78" rx="39" fill="${ink}"/></g>`;
	}
	return `<g transform="translate(0 40)">
	<defs><clipPath id="hat"><path d="${hat}"/></clipPath></defs>
	<path d="${hat}" fill="${ink}"/>
	<rect x="250" y="612" width="520" height="46" fill="${band}" clip-path="url(#hat)"/>
	<rect x="214" y="690" width="596" height="78" rx="39" fill="${ink}"/>
	<path d="${big}" fill="${spark}"/>
	<path d="${small}" fill="${spark}" opacity="0.85"/></g>`;
}

const svg = (body, size = 1024, bg = null, scale = 1) => {
	const offset = (1024 - 1024 * scale) / 2;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">${bg ?? ""}<g transform="translate(${offset} ${offset}) scale(${scale})">${body}</g></svg>`;
};

const tile = `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PINE}"/><stop offset="1" stop-color="${PINE_DEEP}"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#bg)"/>`;

const files = [
	// iOS and the default: full bleed, no transparency (iOS rounds the corners itself).
	{ name: "icon.png", size: 1024, svg: svg(mark(PAPER, AMBER), 1024, tile, 0.92), opaque: true },
	// Android adaptive: the mark inside the 66% safe zone on transparent, over a plain background.
	{ name: "android-icon-foreground.png", size: 512, svg: svg(mark(PAPER, AMBER), 1024, null, 0.62) },
	{ name: "android-icon-background.png", size: 512, svg: svg("", 1024, tile), opaque: true },
	{ name: "android-icon-monochrome.png", size: 432, svg: svg(mark("#FFFFFF", "#FFFFFF", "#FFFFFF", true), 1024, null, 0.62) },
	{ name: "splash-icon.png", size: 1024, svg: svg(mark(PINE, AMBER, AMBER), 1024, null, 0.8) },
	{ name: "favicon.png", size: 48, svg: svg(mark(PAPER, AMBER), 1024, `<rect width="1024" height="1024" rx="220" fill="${PINE}"/>`, 1.0) },
];

mkdirSync(join(assets, "src"), { recursive: true });
writeFileSync(join(assets, "src", "gandalf-mark.svg"), svg(mark(PAPER, AMBER), 1024, tile, 0.92));

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const f of files) {
	await page.setViewportSize({ width: f.size, height: f.size });
	const sized = f.svg.replace(/width="1024" height="1024" viewBox/, `width="${f.size}" height="${f.size}" viewBox`);
	await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
	const out = join(assets, f.name);
	await page.screenshot({ path: out, omitBackground: !f.opaque, clip: { x: 0, y: 0, width: f.size, height: f.size } });
	if (f.opaque) execFileSync("convert", [out, "-alpha", "off", out]);
	console.log(out);
}
await browser.close();
