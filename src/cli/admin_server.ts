import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { createLogger } from "../adapters/logging/logger.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { loadEnv } from "../config/env.js";
import { buildAdminApp } from "../http/admin/app.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";

/** `pnpm admin`: the read-only inspection UI. Binds to ADMIN_HOST (default 127.0.0.1) on ADMIN_PORT (default 4301). */
async function main(): Promise<void> {
	const env = loadEnv(process.env, { require: ["ADMIN_PASSWORD"] });
	const logger = createLogger({ level: env.LOG_LEVEL });
	const handle = await openDatabase(process.env);
	const app = buildAdminApp({
		services: {
			db: handle.db,
			clock: new SystemClock(),
			ids: new RandomIdGenerator(),
			config: loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
		},
		admin_password: env.ADMIN_PASSWORD,
		logger,
	});
	let stopping = false;
	const shutdown = async (signal: string): Promise<void> => {
		if (stopping) return;
		stopping = true;
		logger.info({ event: "admin_shutdown", signal });
		await app.close();
		await handle.close();
	};
	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		process.once(signal, () => {
			void shutdown(signal).then(() => process.exit(0));
		});
	}
	const url = await app.listen({ host: env.ADMIN_HOST, port: env.ADMIN_PORT });
	logger.info({ event: "admin_listening", url, driver: handle.driver });
}

if (isDirectRun(import.meta.url)) await runCli("admin", main);
