/**
 * `pnpm docs:archive`: shrinks docs/limitations.md by moving dated "## " sections older than a
 * cutoff, verbatim, into docs/archive/limitations-archive.md. limitations.md keeps an
 * "## Archived sections" index right after the preamble (every archived heading plus
 * "Still open in the archive: ..."). The run refuses (throws) if any id token would be lost.
 * Usage: tsx scripts/archive_docs.ts [--cutoff YYYY-MM-DD] [--check]
 * The default cutoff is 7 days before the newest section date. --check writes nothing and
 * exits 1 when running would change a file. knowledge/decisions.md is never touched.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Section {
	heading: string;
	date: string | null;
	text: string;
}

export interface Split {
	preamble: string;
	sections: Section[];
}

export interface ArchiveResult {
	kept: string;
	archive: string;
	moved: string[];
}

export interface Args {
	cutoff: string | null;
	check: boolean;
}

const INDEX_HEADING = "## Archived sections";
const OPEN_PREFIX = "Still open in the archive: ";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ARCHIVE_HEADER =
	"# Limitations archive\n\n" +
	"Old dated sections of docs/limitations.md, moved here verbatim by `pnpm docs:archive`.\n" +
	"docs/limitations.md keeps an index of these sections and of every id still open in them.\n\n";

function assertDate(value: string): void {
	const ok =
		DATE_RE.test(value) &&
		new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
	if (!ok) throw new Error(`not a YYYY-MM-DD date: ${JSON.stringify(value)}`);
}

/** Splits at lines that start with "## ". Text before the first one is the preamble. */
export function splitSections(text: string): Split {
	const starts = [...text.matchAll(/^## /gm)].map((m) => m.index ?? 0);
	const first = starts[0];
	if (first === undefined) return { preamble: text, sections: [] };
	const sections: Section[] = starts.map((start, i) => {
		const body = text.slice(start, starts[i + 1] ?? text.length);
		const nl = body.indexOf("\n");
		const heading = nl === -1 ? body : body.slice(0, nl);
		const date = /\d{4}-\d{2}-\d{2}/.exec(heading)?.[0] ?? null;
		return { heading, date, text: body };
	});
	return { preamble: text.slice(0, first), sections };
}

/** Every [A-Z]{1,4}-<digits> token at word boundaries. */
export function idTokens(text: string): Set<string> {
	return new Set(text.match(/\b[A-Z]{1,4}-\d+\b/g) ?? []);
}

function compareIds(a: string, b: string): number {
	const [pa = "", na = ""] = a.split("-");
	const [pb = "", nb = ""] = b.split("-");
	if (pa !== pb) return pa < pb ? -1 : 1;
	return Number(na) - Number(nb);
}

const OPEN_STATE = /^(open|unproven|unobserved|partly|question)/i;

/** Ids of table rows whose last cell reads as an open state; sorted, de-duplicated. */
export function openIds(text: string): string[] {
	const found = new Set<string>();
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line.startsWith("|")) continue;
		const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
		cells.shift();
		if (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
		if (cells.length < 2) continue;
		const id = cells[0] ?? "";
		if (!/^[A-Z]{1,4}-\d+$/.test(id)) continue;
		if (OPEN_STATE.test(cells[cells.length - 1] ?? "")) found.add(id);
	}
	return [...found].sort(compareIds);
}

function indexSection(archive: string): string {
	const headings = splitSections(archive).sections.map((s) =>
		s.heading.slice(3),
	);
	const open = openIds(archive);
	const lines = [
		INDEX_HEADING,
		"",
		"Older dated sections live verbatim in docs/archive/limitations-archive.md (moved by `pnpm docs:archive`).",
		"",
		...headings.map((h) => `- ${h}`),
		"",
		`${OPEN_PREFIX}${open.length === 0 ? "none" : open.join(", ")}`,
		"",
		"",
	];
	return lines.join("\n");
}

function append(base: string, piece: string): string {
	return base === "" || base.endsWith("\n")
		? base + piece
		: `${base}\n${piece}`;
}

export function archiveLimitations(
	input: string,
	options: { cutoff: string; archive?: string },
): ArchiveResult {
	assertDate(options.cutoff);
	const { preamble, sections } = splitSections(input);
	const rest = sections.filter((s) => s.heading !== INDEX_HEADING);
	const moving = rest.filter((s) => s.date !== null && s.date < options.cutoff);
	const keeping = rest.filter((s) => !moving.includes(s));

	let archive = options.archive ?? ARCHIVE_HEADER;
	for (const s of moving) archive = append(archive, s.text);

	let head = preamble;
	if (head !== "" && !head.endsWith("\n\n"))
		head += head.endsWith("\n") ? "\n" : "\n\n";
	const kept =
		head + indexSection(archive) + keeping.map((s) => s.text).join("");

	const after = new Set([...idTokens(kept), ...idTokens(archive)]);
	const lost = [...idTokens(input)].filter((id) => !after.has(id));
	if (lost.length > 0)
		throw new Error(`refusing to lose ids: ${lost.join(", ")}`);
	return { kept, archive, moved: moving.map((s) => s.heading) };
}

export function parseArgs(argv: string[]): Args {
	let cutoff: string | null = null;
	let check = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--check") check = true;
		else if (arg === "--cutoff") {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith("--"))
				throw new Error("--cutoff needs a YYYY-MM-DD value");
			assertDate(value);
			cutoff = value;
			i++;
		} else throw new Error(`unknown argument: ${String(arg)}`);
	}
	return { cutoff, check };
}

function defaultCutoff(limitations: string): string {
	const dates = splitSections(limitations)
		.sections.map((s) => s.date)
		.filter((d): d is string => d !== null)
		.sort();
	const newest = dates[dates.length - 1];
	if (newest === undefined) return "0001-01-01";
	const t = new Date(`${newest}T00:00:00Z`);
	t.setUTCDate(t.getUTCDate() - 7);
	return t.toISOString().slice(0, 10);
}

function lineCount(text: string): number {
	return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

function main(): void {
	const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const limitationsPath = join(root, "docs", "limitations.md");
	const archivePath = join(root, "docs", "archive", "limitations-archive.md");
	try {
		const args = parseArgs(process.argv.slice(2));
		const input = readFileSync(limitationsPath, "utf8");
		const existing = existsSync(archivePath)
			? readFileSync(archivePath, "utf8")
			: undefined;
		const cutoff = args.cutoff ?? defaultCutoff(input);
		const options =
			existing === undefined ? { cutoff } : { cutoff, archive: existing };
		const result = archiveLimitations(input, options);

		const after = new Set([
			...idTokens(result.kept),
			...idTokens(result.archive),
		]);
		const lost = [...idTokens(input)].filter((id) => !after.has(id));
		if (lost.length > 0) {
			process.stderr.write(`refusing to lose ids: ${lost.join(", ")}\n`);
			process.exitCode = 1;
			return;
		}

		const changed =
			result.kept !== input || result.archive !== (existing ?? "");
		if (args.check) {
			if (!changed) {
				process.stdout.write("docs archive: up to date\n");
				return;
			}
			process.stdout.write(
				`docs archive: would move ${result.moved.length} section(s) (cutoff ${cutoff})\n`,
			);
			for (const heading of result.moved)
				process.stdout.write(`  ${heading}\n`);
			process.exitCode = 1;
			return;
		}
		mkdirSync(dirname(archivePath), { recursive: true });
		writeFileSync(archivePath, result.archive);
		writeFileSync(limitationsPath, result.kept);
		process.stdout.write(
			`moved ${result.moved.length} sections, limitations.md ${lineCount(input)} -> ${lineCount(result.kept)} lines\n`,
		);
	} catch (error) {
		process.stderr.write(
			`${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	}
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main();
}
