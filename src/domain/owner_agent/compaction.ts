/**
 * Where a session may be cut, and which old results are dropped first. Ported from
 * trent-core `sessions/compaction.ts` (planCompaction, boundaries) and `solo/compaction.ts`
 * (pruneToolResults, the fixed headings). Trent is MIT-licensed and the owner's own repository.
 */

/** A tool result shorter than this is left alone: its stub would save nothing. */
const PRUNE_MIN_CHARS = 240;
const STUB = "[pruned: ";
const MIN_KEPT = 2;

export const SUMMARY_HEADINGS = [
	"Goal",
	"Constraints",
	"Progress",
	"Findings",
	"Files",
	"Next steps",
] as const;

export interface Sized {
	readonly role: "user" | "assistant" | "tool";
	readonly chars: number;
}

/** A tool message belongs to the assistant message before it, so a cut never falls on one. */
function boundaries(messages: readonly Sized[]): number[] {
	return messages.flatMap((message, i) => (message.role === "tool" ? [] : [i]));
}

/** The newest messages that fit `budget` characters, from a legal cut. */
export function planCompaction(
	messages: readonly Sized[],
	budget: number,
): { readonly keep_from: number } {
	const legal = boundaries(messages);
	let chosen = legal.at(-1) ?? 0;
	for (const index of legal.toReversed()) {
		const tail = messages.slice(index);
		const size = tail.reduce((n, m) => n + m.chars, 0);
		if (size > budget && tail.length >= MIN_KEPT) break;
		chosen = index;
	}
	return { keep_from: chosen };
}

/** An old result as one line; undefined when it is short or already a stub. */
export function pruneStub(tool: string, content: string): string | undefined {
	if (content.length < PRUNE_MIN_CHARS || content.startsWith(STUB))
		return undefined;
	return `${STUB}${tool}, ${content.length} characters; this old result was dropped to keep the session within its budget. Call the tool again if you need it.]`;
}
