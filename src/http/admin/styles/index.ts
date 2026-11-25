/**
 * The one inline stylesheet of the record pages, in layers: the shared tokens and base sheet
 * (src/domain/design), then base, shell, components, data (tables, rows, facts), pages and
 * print. No external asset of any kind: no font file, no image, no url(), no @import (the
 * Content-Security-Policy would refuse them anyway).
 */
import { BASE_CSS } from "../../../domain/design/base.js";
import { tokensCss } from "../../../domain/design/tokens.js";
import { ADMIN_BASE_CSS } from "./base.js";
import { COMPONENTS_CSS } from "./components.js";
import { DATA_CSS } from "./data.js";
import { PAGES_CSS } from "./pages.js";
import { PRINT_CSS } from "./print.js";
import { SHELL_CSS } from "./shell.js";

export const STYLESHEET = [
	tokensCss(),
	BASE_CSS,
	ADMIN_BASE_CSS,
	SHELL_CSS,
	COMPONENTS_CSS,
	DATA_CSS,
	PAGES_CSS,
	PRINT_CSS,
]
	// Comments stay in the source; the page ships without them.
	.map((layer) => layer.replace(/\/\*[\s\S]*?\*\//g, "").trim())
	.join("\n");
