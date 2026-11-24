/**
 * Skills (SKILL.md folders). A catalogue only finds and fetches. Whatever it fetches goes to
 * quarantine, is hashed and scanned, and joins the stockpile only after the owner approves
 * that exact hash; its scripts run only in the sandboxed shell.
 */

export interface SkillListing {
	/** The catalogue's own reference, given back to `fetch`. */
	readonly ref: string;
	readonly name: string;
	readonly description: string;
	readonly source: string;
}

export interface SkillFile {
	readonly path: string;
	readonly text: string;
}

export interface SkillCatalogue {
	readonly kind: "local" | "online";
	search(query: string, signal: AbortSignal): Promise<SkillListing[]>;
	fetch(ref: string, signal: AbortSignal): Promise<SkillFile[]>;
}

export interface SkillStore {
	readonly catalogues: readonly SkillCatalogue[];
	/** Writes into quarantine only; returns the content hash. */
	quarantine(files: readonly SkillFile[]): Promise<string>;
	/** The files under a hash, re-hashed as they are read; undefined when they do not match. */
	readQuarantined(sha256: string): Promise<SkillFile[] | undefined>;
	/** Copies an approved hash into the workspace for the sandboxed shell; its folder. */
	install(sha256: string): Promise<string | undefined>;
}
