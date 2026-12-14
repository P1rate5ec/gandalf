import { and, desc, eq, ne } from "drizzle-orm";
import type { WebsiteFetcher } from "../../adapters/website/port.js";
import {
	type BusinessFile,
	factAt,
	previewFacts,
	readBusinessFile,
} from "../../config/business_file.js";
import { factProposals, websiteImports } from "../../db/schema.js";
import {
	type Candidate,
	extractFacts,
	fromQuote,
	IMPORT_PATHS,
	IMPORT_TITLES,
	isImportPath,
	quoteOnPage,
	type ReadPage,
} from "../../domain/onboarding/extract.js";
import { factWords } from "../../domain/onboarding/fact_words.js";
import { pageText, readPage } from "../../domain/onboarding/html.js";
import {
	ALLOW_ALL,
	DISALLOW_ALL,
	parseRobots,
	type Robots,
	robotsAllow,
} from "../../domain/onboarding/robots.js";
import {
	linkScore,
	linkToFollow,
	sameSite,
	startAddress,
} from "../../domain/onboarding/site_address.js";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { proposeFact } from "../owner_day/facts.js";

/*
 * OWNER ONLY. "Paste your website, see what Gandalf would say" (D-164): a bounded reading of the
 * owner's own site, robots.txt kept, through the website adapter (every hop's address checked);
 * candidate facts read from the pages by fixed rules, and, only when switched on, words a model
 * pointed at, kept only when they are really on the page and read the same way. Each candidate
 * becomes a proposal (source "website") with its page and words; nothing reaches the business
 * file until the owner accepts that exact value (services/owner/facts_apply.ts). A fact the pages
 * do not state is not proposed: it stays unknown.
 */

export const IMPORT_LIMITS = Object.freeze({
	max_pages: 8,
	total_ms: 60_000,
	total_bytes: 4 * 1024 * 1024,
	max_pointers: 30,
});

/** Points at words on the pages; what it says is checked, never used as it stands. */
export interface FactPointer {
	point(
		pages: readonly { url: string; text: string }[],
		signal: AbortSignal,
	): Promise<unknown>;
}

export interface ImportDeps extends ServiceDeps {
	readonly fetcher: WebsiteFetcher;
	readonly pointer?: FactPointer | undefined;
}

export type ImportFailure =
	| "bad_address"
	| "blocked_address"
	| "dns_failed"
	| "robots_refused"
	| "robots_unreachable"
	| "nothing_read"
	| "file_unreadable";

/** Plain words for every failure, said the same on every screen. */
export const IMPORT_FAILURE_WORDS: Readonly<Record<ImportFailure, string>> = {
	bad_address:
		"That is not an address Gandalf reads. Use your public website, such as https://www.example.com.",
	blocked_address:
		"That address leads inside a private network, so it is not read.",
	dns_failed: "No website answers at that name. Check the spelling.",
	robots_refused:
		"The website's robots.txt asks programs not to read it, so it was not read.",
	robots_unreachable:
		"The website's robots.txt could not be read, so nothing else was read.",
	nothing_read:
		"No page of the website could be read. It may be down, or not a web page.",
	file_unreadable: "The business file cannot be read, so nothing was proposed.",
};

export interface PageRead {
	readonly url: string;
	/** A fixed word: read, or why not. */
	readonly result: string;
}

export interface Skipped {
	readonly path: string;
	readonly why:
		| "already_in_file"
		| "waiting_on_you"
		| "not_valid"
		| "not_storable";
}

export interface ImportOutcome {
	readonly import_id: string;
	readonly address: string;
	readonly pages: readonly PageRead[];
	readonly proposed: number;
	readonly skipped: readonly Skipped[];
	readonly used_model: boolean;
}

type Failure = { code: ImportFailure; import_id: string | null };

const refusalOf = (code: string): ImportFailure | undefined =>
	code === "bad_address" || code === "blocked_address" || code === "dns_failed"
		? code
		: undefined;

async function robotsFor(
	deps: ImportDeps,
	start: URL,
	signal: AbortSignal,
): Promise<Robots | ImportFailure> {
	const url = new URL("/robots.txt", start);
	const got = await deps.fetcher.fetch({
		url,
		kind: "robots",
		may_follow: (next) => sameSite(next, start),
		signal,
	});
	if (got.ok) return parseRobots(got.page.body.slice(0, 512 * 1024));
	const refused = refusalOf(got.code);
	if (refused !== undefined) return refused;
	// RFC 9309: a missing file (4xx) allows everything; one that cannot be reached allows nothing.
	if (
		got.code === "http_error" &&
		got.status !== undefined &&
		got.status >= 400 &&
		got.status < 500
	)
		return ALLOW_ALL;
	if (got.code === "not_a_page" || got.code === "redirect_refused")
		return ALLOW_ALL;
	return DISALLOW_ALL;
}

/** The pages, read breadth-first by how useful their links look, within every cap. */
async function readSite(
	deps: ImportDeps,
	start: URL,
	robots: Robots,
	signal: AbortSignal,
): Promise<{ pages: ReadPage[]; log: PageRead[]; first?: string }> {
	const pages: ReadPage[] = [];
	const log: PageRead[] = [];
	const seen = new Set<string>([start.href]);
	const queue: { url: URL; score: number }[] = [
		{ url: start, score: Number.POSITIVE_INFINITY },
	];
	let bytes = 0;
	let first: string | undefined;
	while (
		queue.length > 0 &&
		pages.length < IMPORT_LIMITS.max_pages &&
		log.length < IMPORT_LIMITS.max_pages * 2
	) {
		if (signal.aborted) {
			log.push({ url: queue[0]?.url.href ?? start.href, result: "time_up" });
			break;
		}
		queue.sort((a, b) => b.score - a.score);
		const next = queue.shift();
		if (next === undefined) break;
		const { url } = next;
		if (!robotsAllow(robots, `${url.pathname}${url.search}`)) {
			log.push({ url: url.href, result: "robots_refused" });
			first ??= "robots_refused";
			continue;
		}
		const got = await deps.fetcher.fetch({
			url,
			kind: "page",
			may_follow: (hop) => sameSite(hop, start),
			signal,
		});
		if (!got.ok) {
			log.push({ url: url.href, result: got.code });
			first ??= got.code;
			continue;
		}
		const final = new URL(got.page.url);
		if (
			final.href !== url.href &&
			seen.has(final.href) &&
			pages.some((p) => p.url === final.href)
		) {
			log.push({ url: url.href, result: "same_page" });
			continue;
		}
		seen.add(final.href);
		bytes += got.page.body.length;
		const words = readPage(got.page.body);
		pages.push({ url: final.href, words });
		log.push({
			url: final.href,
			result: got.page.truncated ? "read_start_only" : "read",
		});
		if (bytes >= IMPORT_LIMITS.total_bytes) break;
		for (const link of words.links) {
			const to = linkToFollow(link.href, final, start);
			if (to === null || seen.has(to.href)) continue;
			seen.add(to.href);
			queue.push({ url: to, score: linkScore(to, link.text) });
		}
	}
	return { pages, log, ...(first === undefined ? {} : { first }) };
}

/** The model's pointers that hold: a path we read, a page we read, words on it, a value from them. */
export function checkPointers(
	said: unknown,
	pages: readonly ReadPage[],
	found: readonly Candidate[],
	ctx: { today: string; country?: string | undefined },
): Candidate[] {
	const list = Array.isArray(said)
		? said
		: said !== null &&
				typeof said === "object" &&
				Array.isArray((said as { facts?: unknown }).facts)
			? (said as { facts: unknown[] }).facts
			: [];
	const out: Candidate[] = [];
	for (const item of list.slice(0, IMPORT_LIMITS.max_pointers)) {
		if (item === null || typeof item !== "object") continue;
		const { path, url, quote } = item as Record<string, unknown>;
		if (
			typeof path !== "string" ||
			typeof url !== "string" ||
			typeof quote !== "string"
		)
			continue;
		if (!isImportPath(path)) continue;
		if (found.some((c) => c.path === path) || out.some((c) => c.path === path))
			continue;
		const page = pages.find((p) => p.url === url);
		if (page === undefined || !quoteOnPage(page.words, quote)) continue;
		const value = fromQuote(path, quote, ctx);
		if (value === undefined) continue;
		out.push({
			path,
			value,
			quote: quote.trim().slice(0, 600),
			url,
			found: "model",
		});
	}
	return out;
}

const countryOfFile = (file: BusinessFile): string | undefined => {
	const c = factAt(file.raw, "locale.default_country");
	return typeof c === "string" ? c : undefined;
};

/** Reads the site and proposes what it states. The business file is read, never written. */
export async function importWebsite(
	deps: ImportDeps,
	input: { address: string; file: string; signal?: AbortSignal },
): Promise<Result<ImportOutcome, Failure>> {
	const start = startAddress(input.address);
	if (!start.ok) return err({ code: "bad_address", import_id: null });
	let file: BusinessFile;
	try {
		file = readBusinessFile(input.file);
	} catch {
		return err({ code: "file_unreadable", import_id: null });
	}
	const started = deps.clock.now();
	const signal = AbortSignal.any([
		AbortSignal.timeout(IMPORT_LIMITS.total_ms),
		...(input.signal === undefined ? [] : [input.signal]),
	]);
	const robots = await robotsFor(deps, start.url, signal);
	let pages: ReadPage[] = [];
	let log: PageRead[] = [];
	let failure: ImportFailure | undefined;
	if (typeof robots === "string") failure = robots;
	else if (robots === DISALLOW_ALL) failure = "robots_unreachable";
	else {
		const read = await readSite(deps, start.url, robots, signal);
		pages = read.pages;
		log = read.log;
		if (pages.length === 0)
			failure =
				read.first === "robots_refused"
					? "robots_refused"
					: (refusalOf(read.first ?? "") ?? "nothing_read");
	}
	const ctx = {
		today: started.toISOString().slice(0, 10),
		country: countryOfFile(file),
	};
	let candidates = failure === undefined ? extractFacts(pages, ctx) : [];
	let used_model = false;
	if (failure === undefined && deps.pointer !== undefined && !signal.aborted) {
		used_model = true;
		try {
			const said = await deps.pointer.point(
				pages.map((p) => ({ url: p.url, text: pageText(p.words) })),
				signal,
			);
			candidates = [
				...candidates,
				...checkPointers(said, pages, candidates, ctx),
			];
		} catch {
			// A model that fails adds nothing; what was read by the rules stands.
		}
	}
	const import_id = deps.ids.uuid();
	const finished = deps.clock.now();
	await deps.db.insert(websiteImports).values({
		id: import_id,
		address: start.url.href,
		state: failure === undefined ? "done" : "failed",
		outcome: failure ?? null,
		pagesJson: log.map((p) => ({ url: p.url.slice(0, 300), result: p.result })),
		facts: 0,
		usedModel: used_model,
		startedAt: started,
		finishedAt: finished,
	});
	if (failure !== undefined) {
		await recordAudit(deps.db, {
			actor_type: "owner",
			action: "website_import_failed",
			entity_type: "website_import",
			entity_id: import_id,
			data: { outcome: failure },
			at: finished,
		});
		return err({ code: failure, import_id });
	}
	const waiting = await deps.db
		.select({ path: factProposals.path })
		.from(factProposals)
		.where(
			and(
				eq(factProposals.state, "proposed"),
				ne(factProposals.source, "website"),
			),
		);
	const skipped: Skipped[] = [];
	let proposed = 0;
	for (const c of candidates) {
		if (waiting.some((w) => w.path === c.path)) {
			skipped.push({ path: c.path, why: "waiting_on_you" });
			continue;
		}
		const now = factAt(file.raw, c.path);
		if (now !== undefined && canonicalJson(now) === canonicalJson(c.value)) {
			skipped.push({ path: c.path, why: "already_in_file" });
			continue;
		}
		if (!previewFacts(file, [{ path: c.path, value: c.value }]).ok) {
			skipped.push({ path: c.path, why: "not_valid" });
			continue;
		}
		const made = await proposeFact(deps, {
			path: c.path,
			value: c.value,
			words: c.quote,
			source: "website",
			website: { source_url: c.url, import_id },
		});
		if (!made.ok) {
			skipped.push({ path: c.path, why: "not_storable" });
			continue;
		}
		proposed++;
	}
	await deps.db
		.update(websiteImports)
		.set({ facts: proposed })
		.where(eq(websiteImports.id, import_id));
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "website_import_done",
		entity_type: "website_import",
		entity_id: import_id,
		data: {
			pages: pages.length,
			proposed,
			skipped: skipped.length,
			used_model,
		},
		at: finished,
	});
	return ok({
		import_id,
		address: start.url.href,
		pages: log,
		proposed,
		skipped,
		used_model,
	});
}

// --- what the owner reviews ---------------------------------------------------------------

export interface FactForReview {
	readonly proposal_id: string;
	readonly path: string;
	readonly title: string;
	/** The exact value, canonical JSON: what accepting writes, byte for byte. */
	readonly value_json: string;
	/** The value in plain words. */
	readonly shown: string;
	/** What the business file says now, in plain words; "Not known" when nothing. */
	readonly now: string;
	/** The words on the page it was read from. */
	readonly quote: string;
	readonly source_url: string;
	readonly state: "proposed" | "confirmed" | "declined" | "superseded";
	readonly created_at: Date;
}

export interface ImportSummary {
	readonly import_id: string;
	readonly address: string;
	readonly state: "done" | "failed";
	readonly outcome: string | null;
	readonly failure_words: string | null;
	readonly pages: readonly PageRead[];
	readonly facts: number;
	readonly used_model: boolean;
	readonly finished_at: Date;
}

const pagesOf = (value: unknown): PageRead[] =>
	Array.isArray(value)
		? value.flatMap((p) =>
				p !== null &&
				typeof p === "object" &&
				typeof (p as PageRead).url === "string" &&
				typeof (p as PageRead).result === "string"
					? [{ url: (p as PageRead).url, result: (p as PageRead).result }]
					: [],
			)
		: [];

const order = new Map<string, number>(IMPORT_PATHS.map((p, i) => [p, i]));

/** The newest import and its facts; facts waiting for a yes first, in the screen's order. */
export async function latestImport(
	deps: ServiceDeps,
	file: string | undefined,
): Promise<{ summary: ImportSummary; facts: FactForReview[] } | null> {
	const [row] = await deps.db
		.select()
		.from(websiteImports)
		.orderBy(desc(websiteImports.startedAt), desc(websiteImports.id))
		.limit(1);
	if (row === undefined) return null;
	return {
		summary: summaryOf(row),
		facts: await importFacts(deps, row.id, file),
	};
}

function summaryOf(row: typeof websiteImports.$inferSelect): ImportSummary {
	const outcome = row.outcome;
	return {
		import_id: row.id,
		address: row.address,
		state: row.state === "failed" ? "failed" : "done",
		outcome,
		failure_words:
			row.state === "failed" &&
			outcome !== null &&
			outcome in IMPORT_FAILURE_WORDS
				? IMPORT_FAILURE_WORDS[outcome as ImportFailure]
				: null,
		pages: pagesOf(row.pagesJson),
		facts: row.facts,
		used_model: row.usedModel,
		finished_at: row.finishedAt,
	};
}

export async function importSummary(
	deps: ServiceDeps,
	import_id: string,
): Promise<ImportSummary | null> {
	if (!isUuid(import_id)) return null;
	const [row] = await deps.db
		.select()
		.from(websiteImports)
		.where(eq(websiteImports.id, import_id));
	return row === undefined ? null : summaryOf(row);
}

export async function importFacts(
	deps: ServiceDeps,
	import_id: string,
	file: string | undefined,
): Promise<FactForReview[]> {
	if (!isUuid(import_id)) return [];
	const rows = await deps.db
		.select()
		.from(factProposals)
		.where(eq(factProposals.importId, import_id));
	let raw: unknown = {};
	try {
		raw = file === undefined ? {} : readBusinessFile(file).raw;
	} catch {
		raw = {};
	}
	return rows
		.map((row): FactForReview => {
			const value = JSON.parse(row.valueJson) as unknown;
			return {
				proposal_id: row.id,
				path: row.path,
				title: isImportPath(row.path) ? IMPORT_TITLES[row.path] : row.path,
				value_json: row.valueJson,
				shown: factWords(row.path, value),
				now: factWords(row.path, factAt(raw, row.path)),
				quote: row.words,
				source_url: row.sourceUrl ?? "",
				state: row.state as FactForReview["state"],
				created_at: row.createdAt,
			};
		})
		.sort(
			(a, b) =>
				Number(a.state !== "proposed") - Number(b.state !== "proposed") ||
				(order.get(a.path) ?? 99) - (order.get(b.path) ?? 99),
		);
}

/** One website proposal, for an accept or a reject; undefined when it is not one. */
export async function websiteProposal(
	deps: ServiceDeps,
	proposal_id: string,
): Promise<typeof factProposals.$inferSelect | undefined> {
	if (!isUuid(proposal_id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(factProposals)
		.where(
			and(
				eq(factProposals.id, proposal_id),
				eq(factProposals.source, "website"),
			),
		);
	return row;
}
