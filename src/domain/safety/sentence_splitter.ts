/**
 * Incremental sentence splitter for streamed text deltas. Emits a sentence only after
 * its terminator is followed by whitespace, so "$1,200.50" and "2.5" never split even
 * when a delta ends right after the dot. Abbreviations ("St.", "a.m.", "No.") and
 * single-letter initials do not end a sentence (a sentence ending in an abbreviation
 * is merged with the next one: safe, slightly later).
 */

const ABBREVIATIONS = new Set([
	"st",
	"ave",
	"blvd",
	"rd",
	"dr",
	"mr",
	"mrs",
	"ms",
	"jr",
	"sr",
	"ln",
	"ct",
	"hwy",
	"apt",
	"ste",
	"mt",
	"no",
	"vs",
	"a.m",
	"p.m",
	"e.g",
	"i.e",
	"approx",
	"dept",
	"inc",
	"co",
]);
const TERMINATORS = new Set([".", "!", "?"]);
const CLOSERS = new Set(['"', "'", ")", "”", "’", "]"]);

function isWhitespace(char: string | undefined): boolean {
	return char !== undefined && /\s/.test(char);
}

function endsWithAbbreviation(buffer: string, dotIndex: number): boolean {
	let start = dotIndex;
	while (start > 0 && !isWhitespace(buffer[start - 1])) start--;
	const token = buffer
		.slice(start, dotIndex)
		.toLowerCase()
		.replace(/^[("'[]+/, "");
	if (ABBREVIATIONS.has(token)) return true;
	return /^[a-z]$/i.test(token);
}

export class SentenceSplitter {
	private buffer = "";

	/** Feed a streamed delta; returns the sentences that are now complete. */
	push(delta: string): string[] {
		this.buffer += delta;
		const sentences: string[] = [];
		let index = 0;
		while (index < this.buffer.length) {
			const char = this.buffer[index];
			if (char === undefined || !TERMINATORS.has(char)) {
				index++;
				continue;
			}
			let end = index;
			while (TERMINATORS.has(this.buffer[end] ?? "")) end++;
			const clusterEnd = end;
			while (CLOSERS.has(this.buffer[end] ?? "")) end++;
			if (end >= this.buffer.length) break;
			const isSingleDot = clusterEnd - index === 1 && char === ".";
			if (
				!isWhitespace(this.buffer[end]) ||
				(isSingleDot && endsWithAbbreviation(this.buffer, index))
			) {
				index = end;
				continue;
			}
			const sentence = this.buffer.slice(0, end).trim();
			if (sentence) sentences.push(sentence);
			this.buffer = this.buffer.slice(end).trimStart();
			index = 0;
		}
		return sentences;
	}

	/** End of stream: the remaining partial sentence, if any. */
	flush(): string[] {
		const rest = this.buffer.trim();
		this.buffer = "";
		return rest ? [rest] : [];
	}
}
