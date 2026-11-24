/**
 * Skills (SKILL.md folders), text only. A catalogue finds and fetches; what it fetches goes to
 * quarantine, is hashed and scanned, and is used only after the owner approved that exact hash.
 * Scripts are dropped in this round. A skill grants no tools.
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

export interface FetchedSkill {
	readonly source: string;
	/** Pinned commit for a remote skill; "local" for a folder of the owner's. */
	readonly revision: string;
	readonly files: readonly SkillFile[];
	/** Paths that were not taken (scripts, other files). */
	readonly dropped: readonly string[];
}

/** One task's approved searching: these hosts, GET only, so many requests, until then. */
export interface SkillGrant {
	readonly hosts: readonly string[];
	requests_left: number;
	readonly until_ms: number;
}

export interface SkillCatalogue {
	readonly kind: "local" | "online";
	/** Hosts an online catalogue talks to; the owner approves exactly these. */
	readonly hosts: readonly string[];
	search(
		query: string,
		signal: AbortSignal,
		grant?: SkillGrant,
	): Promise<SkillListing[]>;
	fetch(
		ref: string,
		signal: AbortSignal,
		grant?: SkillGrant,
	): Promise<FetchedSkill>;
}

export class SkillError extends Error {
	readonly code: string;
	constructor(code: string) {
		super(`skill: ${code}`);
		this.name = "SkillError";
		this.code = code;
	}
}

export interface SkillStore {
	readonly catalogues: readonly SkillCatalogue[];
	/** Writes into quarantine only; returns the hash of every path and byte. */
	quarantine(files: readonly SkillFile[]): Promise<string>;
	/** The files under a hash, hashed again as they are read; undefined when they differ. */
	read(sha256: string): Promise<SkillFile[] | undefined>;
}
