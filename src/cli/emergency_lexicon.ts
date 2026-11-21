import { readFileSync } from "node:fs";
import { parseEmergencyLexicon } from "../domain/safety/index.js";

/*
 * The emergency lexicon every command that runs calls loads (the brain, the chat). It lives in a
 * file of its own, not in brain_server.ts: no file under src/ may import the brain's entry file
 * (import-boundary rule brain-app-only-from-brain-cli; wave 3 task 2a, review T2A-12).
 */

const LEXICON_URL = new URL(
	"../../references/emergency_lexicon.yaml",
	import.meta.url,
);

export function loadEmergencyLexicon() {
	const parsed = parseEmergencyLexicon(readFileSync(LEXICON_URL, "utf8"));
	if (!parsed.ok) throw new Error(`emergency lexicon: ${parsed.error.message}`);
	return parsed.value;
}
