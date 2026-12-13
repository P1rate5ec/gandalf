import { resolve } from "node:path";
import { FilePhotoStore } from "../adapters/lead_photos/file_store.js";
import { createLogger } from "../adapters/logging/logger.js";
import { FolderPhotoStore } from "../adapters/photos/folder.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { EnvError, loadEnv } from "../config/env.js";
import { buildAdminApp } from "../http/admin/app.js";
import {
	type AdminLogin,
	type LoginReadFailure,
	readLoginFile,
} from "../http/admin/login_store.js";
import { resaleDevices } from "../owner/resale_devices.js";
import { connectionsKit } from "./connections_kit.js";
import { messagePort } from "./message_port.js";
import { websiteReader } from "./onboard_kit.js";
import { onboardPort } from "./onboard_port.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { withOwnerStyle } from "./owner_deps.js";
import { runCli } from "./run_cli.js";
import { closeAfterFailedStart } from "./server_start.js";
import { serviceDeps } from "./service_deps.js";
import { stylePort } from "./style_port.js";

const LOGIN_PROBLEMS: Readonly<Record<LoginReadFailure, string>> = {
	missing:
		"admin: no inspection login exists yet. Run `pnpm admin:set-login` yourself in a terminal.",
	unreadable:
		"admin: the inspection login file cannot be read; refusing to start.",
	invalid:
		"admin: the inspection login file is invalid; refusing to start. Run `pnpm admin:set-login` yourself to replace it.",
	insecure_permissions:
		"admin: the inspection login file has group or world permissions (it must be mode 0600); refusing to start.",
};

export type AdminLoginResolution =
	| { ok: true; login: AdminLogin }
	| { ok: false; message: string };

/** Loads the one login or explains in one line why the server must not start. Never echoes anything from the file. */
export function resolveAdminLogin(path: string): AdminLoginResolution {
	const result = readLoginFile(path);
	return result.ok
		? { ok: true, login: result.login }
		: { ok: false, message: LOGIN_PROBLEMS[result.reason] };
}

/** `pnpm admin`: the read-only inspection UI. Binds to ADMIN_HOST (default 127.0.0.1) on ADMIN_PORT (default 4301). */
async function main(): Promise<void> {
	const env = loadEnv(process.env);
	const resolved = resolveAdminLogin(resolve(env.ADMIN_LOGIN_FILE));
	if (!resolved.ok) {
		process.stderr.write(`${resolved.message}\n`);
		process.exitCode = 1;
		return;
	}
	const logger = createLogger({ level: env.LOG_LEVEL });
	logger.info({ event: "admin_login_loaded" });
	const handle = await openDatabase(process.env, { logger });
	// DR2-1: a start-up failure after the database opened (a taken port, say) closes the app
	// and the database before the error reaches runCli, so the process can exit.
	let app: ReturnType<typeof buildAdminApp> | undefined;
	try {
		const businessPath = resolve(
			process.env.ADMIN_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH,
		);
		const config = loadBusinessConfig(businessPath);
		const reader = websiteReader(process.env);
		if (reader.problems.length > 0) throw new EnvError(reader.problems);
		const services = withOwnerStyle(
			serviceDeps(handle.db, config, env.SITE_LINK_SECRET),
		);
		const started = buildAdminApp({
			services,
			messages: messagePort(services),
			style: stylePort(services),
			connections: connectionsKit(process.env),
			login: resolved.login,
			onboard: onboardPort({
				services,
				file: businessPath,
				website: reader.website,
			}),
			photos: new FilePhotoStore(env.PHOTO_DIR),
			job_photos: new FolderPhotoStore(env.JOB_PHOTO_DIR),
			logger,
			resale: resaleDevices(process.env, process.cwd()).devices,
			...(/^[1-9]\d{1,4}$/.test(process.env.OWNER_PORT ?? "")
				? { owner_port: Number(process.env.OWNER_PORT) }
				: {}),
		});
		app = started;
		let stopping = false;
		const shutdown = async (signal: string): Promise<void> => {
			if (stopping) return;
			stopping = true;
			logger.info({ event: "admin_shutdown", signal });
			await started.close();
			await handle.close();
		};
		for (const signal of ["SIGINT", "SIGTERM"] as const) {
			process.once(signal, () => {
				void shutdown(signal).then(() => process.exit(0));
			});
		}
		const url = await started.listen({
			host: env.ADMIN_HOST,
			port: env.ADMIN_PORT,
		});
		logger.info({ event: "admin_listening", url, driver: handle.driver });
	} catch (error) {
		await closeAfterFailedStart(app, handle);
		throw error;
	}
}

if (isDirectRun(import.meta.url))
	await runCli("admin", refuseSchemaBehind("admin", main));
