import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import { previewContactDeletion } from "../services/inspection.js";
import {
	type DeletionCounts,
	deleteContactData,
} from "../services/retention.js";
import { isDirectRun, openDatabase } from "./open_database.js";

export interface ContactDeleteContext {
	deps: ServiceDeps;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = "usage: pnpm contact:delete --contact-id <uuid> [--confirm]\n";

function countLines(counts: DeletionCounts): string {
	return Object.entries(counts)
		.map(([name, n]) => `  ${name.padEnd(20)} ${n}\n`)
		.join("");
}

/** `pnpm contact:delete`: dry run unless --confirm (R-21). Prints counts only, never contact data. */
export async function runContactDelete(
	argv: string[],
	ctx: ContactDeleteContext,
): Promise<number> {
	let contactId: string;
	let confirm: boolean;
	try {
		const { values } = parseArgs({
			args: argv,
			options: {
				"contact-id": { type: "string" },
				confirm: { type: "boolean", default: false },
			},
			strict: true,
		});
		if (values["contact-id"] === undefined) throw new Error("missing");
		contactId = values["contact-id"];
		confirm = values.confirm === true;
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	const result = confirm
		? await deleteContactData(ctx.deps, contactId, "admin")
		: await previewContactDeletion(ctx.deps, contactId);
	if (!result.ok) {
		ctx.stderr(
			result.error.code === "already_deleted"
				? "contact:delete: contact was already deleted.\n"
				: "contact:delete: no such contact.\n",
		);
		return 1;
	}
	if (confirm) {
		ctx.stdout(
			`contact:delete: deleted personal data. Counts:\n${countLines(result.value)}`,
		);
	} else {
		ctx.stdout(
			`contact:delete: dry run, nothing changed. Would delete or blank:\n${countLines(result.value)}Re-run with --confirm to apply. This cannot be undone.\n`,
		);
	}
	return 0;
}

async function main(): Promise<void> {
	const handle = await openDatabase();
	try {
		process.exitCode = await runContactDelete(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
			},
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) await main();
