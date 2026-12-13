import type { DbOrTx } from "./deps.js";

/*
 * How code-written drafts get the owner's style without the code that writes them importing the
 * owner's side (D-155). Only owner-side start-up code (src/cli/owner_deps.ts) puts a styler in
 * ServiceDeps; the public processes never have one, so their drafts are unchanged. The styler
 * reads with the caller's own transaction handle and gives the words back as they were if
 * anything fails: a style is never a reason to lose a draft (invariant 7).
 */

export interface DraftStyleInput {
	readonly body: string;
	readonly channel: "sms" | "email";
	/** Whose first name may go in the greeting; null: none. */
	readonly contact_id: string | null;
}

export type DraftStyler = (
	db: DbOrTx,
	input: DraftStyleInput,
) => Promise<string>;
