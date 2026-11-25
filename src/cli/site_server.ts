/**
 * `pnpm site`: the public website (src/http/site), on 127.0.0.1:4330 by default (SITE_PORT). It
 * keeps photos in PHOTO_DIR (var/photos) and reads config/business and the database; with TESTDRIVE=1 the test drive's fictional business and
 * its own database instead. Going public is a reverse proxy in front of it, and Bobby's decision.
 */
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { createLogger } from "../adapters/logging/logger.js";
import { FilePhotoStore } from "../adapters/photo_store/file_store.js";
import {
	type BusinessConfig,
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { loadEnv } from "../config/env.js";
import { buildSiteApp } from "../http/site/app.js";
import { createBookingLinks } from "../services/website/booking_links.js";
import { loadEmergencyLexicon } from "./emergency_lexicon.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";
import { closeAfterFailedStart } from "./server_start.js";
import {
	loadTestdriveBusiness,
	testdriveRefusal,
} from "./testdrive_business.js";

/** The test drive's business in a test drive, else the real one; a message when neither may be. */
function businessFor(
	env: Readonly<Record<string, string | undefined>>,
): BusinessConfig | string {
	if (env.TESTDRIVE !== "1")
		return loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH);
	return testdriveRefusal(env) ?? loadTestdriveBusiness();
}

async function main(): Promise<void> {
	const env = loadEnv(process.env);
	const config = businessFor(process.env);
	if (typeof config === "string") {
		process.stderr.write(`site: ${config}\n`);
		process.exitCode = 1;
		return;
	}
	const logger = createLogger({ level: env.LOG_LEVEL });
	const handle = await openDatabase(process.env, { logger });
	let app: ReturnType<typeof buildSiteApp> | undefined;
	try {
		const started = buildSiteApp({
			services: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config,
				booking_links: createBookingLinks(config, env.SITE_LINK_SECRET),
			},
			host: `127.0.0.1:${env.SITE_PORT}`,
			photos: new FilePhotoStore(env.PHOTO_DIR),
			lexicon: loadEmergencyLexicon(),
			chat:
				env.BRAIN_SITE_TOKEN === undefined
					? undefined
					: {
							brain_url: `http://127.0.0.1:${env.BRAIN_PORT}`,
							token: env.BRAIN_SITE_TOKEN,
						},
			behind_proxy: env.SITE_BEHIND_PROXY,
			logger,
		});
		app = started;
		for (const signal of ["SIGINT", "SIGTERM"] as const)
			process.once(signal, () => {
				void started
					.close()
					.then(() => handle.close())
					.then(() => process.exit(0));
			});
		await started.listen({ host: "127.0.0.1", port: env.SITE_PORT });
		process.stdout.write(`site: http://127.0.0.1:${env.SITE_PORT}\n`);
	} catch (error) {
		await closeAfterFailedStart(app, handle);
		throw error;
	}
}

if (isDirectRun(import.meta.url))
	await runCli("site", refuseSchemaBehind("site", main));
