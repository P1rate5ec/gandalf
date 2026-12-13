/**
 * `pnpm onboard`: the guided interview over the business file, in this terminal. Every answer is
 * kept as a proposal with your words, the exact value is shown, and only a typed "yes" saves it.
 *
 * Usage: pnpm onboard [--client-file] [--website ADDRESS]
 *   OWNER_DATABASE_URL     where the proposals are kept
 *   OWNER_BUSINESS_CONFIG  the business file that is written
 * The client's own file (config/business/business.yaml) is written only with --client-file.
 * An empty line skips a question; "stop" ends. Nothing running reads the file again by itself.
 *
 * --website ADDRESS (D-164) first reads the owner's own website (a few pages, robots.txt kept,
 * public addresses only) and shows each fact it states with the page and the words it came from;
 * only a typed "yes" saves one. ONBOARD_MODEL_READ is not used here: the rules alone read it.
 */
import { createInterface } from "node:readline";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { HttpsFetcher } from "../adapters/website/https.js";
import type { WebsiteFetcher } from "../adapters/website/port.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import {
	factAt,
	isClientFile,
	previewFacts,
	RESTART_NOTE,
	readBusinessFile,
} from "../config/business_file.js";
import { EnvError } from "../config/env.js";
import { INTERVIEW, parseAnswer } from "../domain/onboarding/interview.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	IMPORT_FAILURE_WORDS,
	importFacts,
	importWebsite,
} from "../services/onboarding/website_import.js";
import { confirmFact, declineFact } from "../services/owner/facts_apply.js";
import { proposeFact } from "../services/owner_day/facts.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";

export interface OnboardOptions {
	readonly deps: ServiceDeps;
	readonly file: string;
	readonly client_file: boolean;
	readonly print: (text: string) => void;
	readonly ask: (prompt: string) => Promise<string>;
}

/** One sitting. Answers how many facts were saved. */
export async function onboard(o: OnboardOptions): Promise<number> {
	const { deps, print } = o;
	if (isClientFile(o.file) && !o.client_file) {
		print(
			"This is the client's own business file. Run it again with --client-file if you mean to change it.",
		);
		return 0;
	}
	let saved = 0;
	let file = readBusinessFile(o.file);
	const open = INTERVIEW.filter((q) => factAt(file.raw, q.path) === undefined);
	print(
		`${o.file}\n${INTERVIEW.length - open.length} of ${INTERVIEW.length} questions are answered. An empty line skips a question; "stop" ends.`,
	);
	for (const [i, q] of open.entries()) {
		const words = (
			await o.ask(`\n${i + 1} of ${open.length}. ${q.ask}\n(${q.form})\n> `)
		).trim();
		if (words.toLowerCase() === "stop") break;
		if (words === "") continue;
		const read = parseAnswer(
			q.kind,
			words,
			deps.clock.now().toISOString().slice(0, 10),
		);
		if (!read.ok) {
			print(`Not saved. ${read.message}`);
			continue;
		}
		file = readBusinessFile(o.file);
		const preview = previewFacts(file, [{ path: q.path, value: read.value }]);
		if (!preview.ok) {
			print(`Not saved. ${preview.message}`);
			continue;
		}
		const made = await proposeFact(deps, {
			path: q.path,
			value: read.value,
			words,
			source: "onboarding",
			open_question: q.open_question,
		});
		if (!made.ok) {
			print(`Not saved: ${made.error.code}.`);
			continue;
		}
		print(`${q.path}\n${made.value.value_json}`);
		const answer = (await o.ask('Type "yes" to save exactly this: '))
			.trim()
			.toLowerCase();
		if (answer !== "yes") {
			await declineFact(deps, made.value.proposal_id);
			print("Not saved.");
			continue;
		}
		const done = await confirmFact(deps, {
			proposal_id: made.value.proposal_id,
			path: q.path,
			value_json: made.value.value_json,
			file: o.file,
			...(o.client_file ? { client_file: true } : {}),
		});
		if (!done.ok) {
			print(`Not saved: ${done.error.message ?? done.error.code}`);
			continue;
		}
		saved++;
		print("Saved. The version before it is kept.");
	}
	print(
		saved === 0
			? "\nNothing was changed."
			: `\n${saved} saved. ${RESTART_NOTE}`,
	);
	return saved;
}

/** The website first: each fact it states, shown with its page and words, saved only on "yes". */
export async function onboardFromWebsite(
	o: OnboardOptions & {
		readonly address: string;
		readonly fetcher: WebsiteFetcher;
	},
): Promise<number> {
	const { deps, print } = o;
	if (isClientFile(o.file) && !o.client_file) {
		print(
			"This is the client's own business file. Run it again with --client-file if you mean to change it.",
		);
		return 0;
	}
	print(`Reading ${o.address} (a few pages; robots.txt is kept)...`);
	const read = await importWebsite(
		{ ...deps, fetcher: o.fetcher },
		{ address: o.address, file: o.file },
	);
	if (!read.ok) {
		print(`Nothing was read. ${IMPORT_FAILURE_WORDS[read.error.code]}`);
		return 0;
	}
	const facts = (await importFacts(deps, read.value.import_id, o.file)).filter(
		(f) => f.state === "proposed",
	);
	const pages = read.value.pages.filter((p) =>
		p.result.startsWith("read"),
	).length;
	print(
		`${pages} ${pages === 1 ? "page was" : "pages were"} read. ${facts.length} ${facts.length === 1 ? "fact" : "facts"} to look at; what the website does not say stays unknown.`,
	);
	let saved = 0;
	for (const [i, f] of facts.entries()) {
		print(
			`\n${i + 1} of ${facts.length}. ${f.title} (${f.path})\nThe website says: "${f.quote}"\n  on ${f.source_url}\nIt would be saved as: ${f.shown}\nNow: ${f.now}\nExactly: ${f.value_json}`,
		);
		const answer = (
			await o.ask('Type "yes" to save exactly this, "stop" to end: ')
		)
			.trim()
			.toLowerCase();
		if (answer === "stop") break;
		if (answer !== "yes") {
			await declineFact(deps, f.proposal_id);
			print("Not saved.");
			continue;
		}
		const done = await confirmFact(deps, {
			proposal_id: f.proposal_id,
			path: f.path,
			value_json: f.value_json,
			file: o.file,
			...(o.client_file ? { client_file: true } : {}),
		});
		if (!done.ok) {
			print(`Not saved: ${done.error.message ?? done.error.code}`);
			continue;
		}
		saved++;
		print("Saved. The version before it is kept.");
	}
	print(
		saved === 0
			? "\nNothing was changed."
			: `\n${saved} saved. ${RESTART_NOTE}`,
	);
	return saved;
}

const USAGE = "usage: pnpm onboard [--client-file] [--website ADDRESS]";

async function main(): Promise<void> {
	const args = process.argv.slice(2).filter((arg) => arg !== "--");
	const at = args.indexOf("--website");
	const address = at >= 0 ? args[at + 1] : undefined;
	if (at >= 0 && (address === undefined || address.startsWith("--")))
		throw new EnvError([USAGE]);
	const rest = at >= 0 ? args.filter((_, i) => i !== at && i !== at + 1) : args;
	if (rest.some((arg) => arg !== "--client-file")) throw new EnvError([USAGE]);
	const url = process.env.OWNER_DATABASE_URL ?? "";
	if (url === "") throw new EnvError(["OWNER_DATABASE_URL is missing"]);
	if (!process.stdin.isTTY)
		throw new EnvError([
			"pnpm onboard needs a terminal: an answer is a person's",
		]);
	const path =
		process.env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH;
	const handle = await openDatabase({
		...process.env,
		DATABASE_URL: url,
		DATABASE_MIGRATE: "off",
	});
	const lines = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	try {
		const options: OnboardOptions = {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(path),
			},
			file: path,
			client_file: rest.includes("--client-file"),
			print: (text) => void process.stdout.write(`${text}\n`),
			ask: (prompt) =>
				new Promise((resolve) => lines.question(prompt, resolve)),
		};
		if (address !== undefined)
			await onboardFromWebsite({
				...options,
				address,
				fetcher: new HttpsFetcher(),
			});
		else await onboard(options);
	} finally {
		lines.close();
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) await runCli("onboard", main);
