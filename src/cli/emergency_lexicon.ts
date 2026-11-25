import { readFileSync } from "node:fs";
import { parseEmergencyLexicon } from "../domain/safety/index.js";

const LEXICON_URL = new URL(
	"../../references/emergency_lexicon.yaml",
	import.meta.url,
);

export function loadEmergencyLexicon() {
	const parsed = parseEmergencyLexicon(readFileSync(LEXICON_URL, "utf8"));
	if (!parsed.ok) throw new Error(`emergency lexicon: ${parsed.error.message}`);
	return parsed.value;
}
