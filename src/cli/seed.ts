import { parseArgs } from "node:util";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { seedDemoData } from "../services/demo_seed.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";

export interface SeedContext {
	deps: ServiceDeps;
	env: Readonly<Record<string, string | undefined>>;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = "usage: pnpm seed [--force-demo]\n";

/** `pnpm seed`: demo rows for local exploration. Returns the process exit code. */
export async function runSeed(
	argv: string[],
	ctx: SeedContext,
): Promise<number> {
	let forceDemo: boolean;
	try {
		const { values } = parseArgs({
			args: argv,
			options: { "force-demo": { type: "boolean", default: false } },
			strict: true,
		});
		forceDemo = values["force-demo"] === true;
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	const result = await seedDemoData(ctx.deps, {
		nodeEnv: ctx.env.NODE_ENV,
		forceDemo,
	});
	if (!result.ok) {
		if (result.error.code === "production") {
			ctx.stderr("seed: refusing to run with NODE_ENV=production.\n");
		} else {
			ctx.stderr(
				`seed: the database already holds ${result.error.count} non-seeded contact(s). Pass --force-demo to add demo rows anyway.\n`,
			);
		}
		return 1;
	}
	const r = result.value;
	if (r.already_seeded) {
		const deleted =
			r.deleted_demo_contacts > 0
				? ` ${r.deleted_demo_contacts} deleted demo contact(s) stay deleted.`
				: "";
		ctx.stdout(`seed: demo data already present; nothing changed.${deleted}\n`);
		return 0;
	}
	ctx.stdout(
		`seed: inserted ${r.contacts} contacts, ${r.calls} call, ${r.leads} lead, ${r.appointments} appointment, ${r.tasks} tasks, ${r.products} products (all flagged is_seeded).\n` +
			"seed: every name and number is fictional. Phone numbers are +1 202 555 0100..0199 (the 555-0100..0199 fictional block), which assumes the North American numbering plan for illustration only.\n" +
			"seed: config/business/business.yaml was not touched.\n",
	);
	return 0;
}

async function main(): Promise<void> {
	// W3 2a (T2A-15): read before the database is opened or migrated, so a business
	// configuration that cannot be loaded stops the command with nothing touched.
	const config = loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH);
	// DR-7: an offline command, under the maintenance limits.
	const handle = await openDatabase(process.env, { profile: "batch" });
	try {
		const code = await runSeed(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config,
			},
			env: process.env,
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
		process.exitCode = code;
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("seed", refuseSchemaBehind("seed", main));
