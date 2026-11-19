/**
 * `pnpm ui:preview`, step 1 of 2: builds the preview's data and saves it as a database
 * snapshot. A fresh in-memory database gets the demo seed, then the records of a few real
 * simulator runs (the repo's own conversation fixtures, played through the receptionist
 * with a scripted model), then one demo contact is deleted so a tombstone shows.
 * Every record is seeded or simulated; no real person's data, no server, no login.
 * Step 2 (src/cli/ui_preview.ts) renders the pages from the snapshot; it is a separate
 * command because the simulator side may never reach the inspection UI (import rule
 * public-no-admin).
 * Usage: tsx src/cli/ui_preview_data.ts [--snapshot <file>]
 */
import { chmod, mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ManualClock } from "../adapters/clock/manual.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { parseBusinessConfig } from "../config/business.js";
import { contacts } from "../db/schema.js";
import { openSnapshotDatabase } from "../db/template.js";
import { seedDemoData } from "../services/demo_seed.js";
import type { ServiceDeps } from "../services/deps.js";
import { deleteContactData } from "../services/retention.js";
import { loadFixture } from "../simulator/fixture_schema.js";
import { runFixture } from "../simulator/runner.js";
import { runCli } from "./run_cli.js";
import { copyRun } from "./ui_preview_copy.js";
import {
	DEFAULT_SNAPSHOT,
	PREVIEW_LOCALE,
	PREVIEW_PROVENANCE,
	previewNow,
} from "./ui_preview_settings.js";

const FIXTURES_DIR = fileURLToPath(
	new URL("../../tests/e2e/fixtures/", import.meta.url),
);

/** Which conversations, and how long before the preview's "now" each one started. */
const RUNS: readonly { fixture: string; minutesBefore: number }[] = [
	{ fixture: "happy_construction_lead", minutesBefore: 334 },
	{ fixture: "book_estimate_visit", minutesBefore: 262 },
	{ fixture: "low_confidence_dtmf", minutesBefore: 214 },
	{ fixture: "negotiation_accept_at_target", minutesBefore: 151 },
	{ fixture: "silence_then_close", minutesBefore: 96 },
	{ fixture: "barge_in", minutesBefore: 47 },
	{ fixture: "emergency_language", minutesBefore: 12 },
];
/** The fixtures' own start time (src/simulator/runner.ts DEFAULT_NOW). */
const FIXTURE_NOW = new Date("2030-01-07T15:00:00.000Z");
/** The demo contact whose personal data the preview deletes, to show a tombstone. */
const TOMBSTONE_NAME = "Demo Caller Three";

interface PreviewDataContext {
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE =
	"usage: pnpm ui:preview (step 1: tsx src/cli/ui_preview_data.ts [--snapshot <file>])\n";

/**
 * Writes the snapshot readable by its owner only (0600). A folder this step creates, and
 * the default work folder, are made 0700; a folder named by the caller is left as it is.
 */
async function writeSnapshot(
	path: string,
	bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
	const folder = dirname(path);
	const created = await mkdir(folder, { recursive: true, mode: 0o700 });
	if (created !== undefined || folder === dirname(resolve(DEFAULT_SNAPSHOT)))
		await chmod(folder, 0o700);
	await unlink(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
}

/** Returns the process exit code. */
export async function runUiPreviewData(
	argv: string[],
	ctx: PreviewDataContext,
): Promise<number> {
	let snapshotPath: string;
	try {
		const { values } = parseArgs({
			args: argv,
			options: { snapshot: { type: "string" } },
			strict: true,
			allowPositionals: false,
		});
		snapshotPath = resolve(values.snapshot ?? DEFAULT_SNAPSHOT);
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	const now = previewNow();
	const handle = await openSnapshotDatabase();
	try {
		const deps: ServiceDeps = {
			db: handle.db,
			clock: new ManualClock(now),
			ids: new RandomIdGenerator(),
			config: parseBusinessConfig({ locale: PREVIEW_LOCALE }),
		};
		const seeded = await seedDemoData(deps, {
			nodeEnv: "development",
			forceDemo: false,
		});
		if (!seeded.ok) {
			ctx.stderr(`ui:preview: the demo seed refused: ${seeded.error.code}\n`);
			return 1;
		}
		let failed = 0;
		let copied = 0;
		for (const run of RUNS) {
			const fixture = loadFixture(resolve(FIXTURES_DIR, `${run.fixture}.yaml`));
			const startsAt = now.getTime() - run.minutesBefore * 60_000;
			const result = await runFixture(fixture, {
				inspect: async ({ db }) => {
					const report = await copyRun(
						db,
						handle.db,
						startsAt - FIXTURE_NOW.getTime(),
					);
					copied += report.copied;
				},
			});
			if (result.failures.length > 0) {
				failed++;
				ctx.stderr(
					`ui:preview: simulator fixture ${run.fixture} failed its own expectations (${result.failures.length})\n`,
				);
			}
		}
		const rows = await handle.db.select().from(contacts);
		const tomb = rows.find((c) => c.fullName === TOMBSTONE_NAME);
		if (tomb !== undefined) await deleteContactData(deps, tomb.id, "admin");
		if (failed > 0) return 1;
		await handle.setProvenance(PREVIEW_PROVENANCE);
		await writeSnapshot(snapshotPath, await handle.snapshot());
		ctx.stdout(
			`ui:preview: data ready: the demo seed plus ${RUNS.length} simulated conversations (${copied} records), one demo contact deleted. Every record is seeded or simulated; no real person's data.\n`,
		);
		return 0;
	} finally {
		await handle.close();
	}
}

async function main(): Promise<void> {
	process.exitCode = await runUiPreviewData(process.argv.slice(2), {
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url))
	await runCli("ui:preview", main);
