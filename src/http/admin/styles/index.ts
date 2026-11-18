/**
 * The one inline stylesheet of the inspection UI, in layers: tokens, base, shell,
 * components, data (tables, feeds, facts), pages, motion, print. No external asset of
 * any kind: no font file, no image, no url(), no @import (the Content-Security-Policy
 * would refuse them anyway).
 */
import { BASE_CSS } from "./base.js";
import { COMPONENTS_CSS } from "./components.js";
import { DATA_CSS } from "./data.js";
import { MOTION_CSS } from "./motion.js";
import { PAGES_CSS } from "./pages.js";
import { PRINT_CSS } from "./print.js";
import { SHELL_CSS } from "./shell.js";
import { TOKENS_CSS } from "./tokens.js";

export const STYLESHEET = [
	TOKENS_CSS,
	BASE_CSS,
	SHELL_CSS,
	COMPONENTS_CSS,
	DATA_CSS,
	PAGES_CSS,
	MOTION_CSS,
	PRINT_CSS,
]
	// Comments stay in the source; the page ships without them.
	.map((layer) => layer.replace(/\/\*[\s\S]*?\*\//g, "").trim())
	.join("\n");
