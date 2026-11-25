/**
 * `pnpm onboard`: the guided interview over the business file, in this terminal. Every answer is
 * kept as a proposal with your words, the exact value is shown, and only a typed "yes" saves it.
 *
 * Usage: pnpm onboard [--client-file]
 *   OWNER_DATABASE_URL     where the proposals are kept
 *   OWNER_BUSINESS_CONFIG  the business file that is written
 * The client's own file (config/business/business.yaml) is written only with --client-file.
 * An empty line skips a question; "stop" ends. Nothing running reads the file again by itself.
 */
import { createInterface } from "node:readline";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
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

async function main(): Promise<void> {
	const args = process.argv.slice(2).filter((arg) => arg !== "--");
	if (args.some((arg) => arg !== "--client-file"))
		throw new EnvError(["usage: pnpm onboard [--client-file]"]);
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
		await onboard({
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(path),
			},
			file: path,
			client_file: args.includes("--client-file"),
			print: (text) => void process.stdout.write(`${text}\n`),
			ask: (prompt) =>
				new Promise((resolve) => lines.question(prompt, resolve)),
		});
	} finally {
		lines.close();
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) await runCli("onboard", main);
