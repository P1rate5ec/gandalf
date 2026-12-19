/**
 * `pnpm phone:api`: the owner's phone API (docs/mobile/api-contract.md), on its own port, with its
 * own database connection and the owner's assistant composed as `pnpm owner:server` composes it
 * (invariant 1: nothing of the public receptionist is loaded here). It listens on 127.0.0.1 unless
 * the owner sets PHONE_API_HOST himself; to reach it from away, see docs/runbooks/phone.md.
 *   PHONE_API_HOST       default 127.0.0.1
 *   PHONE_API_PORT       default 4340
 *   PHONE_API_ALLOWED_HOSTS  comma-separated names the Host header may carry besides the loopback
 *                        names and a named bind address (FL-161), e.g. the Tailscale name
 *                        <machine>.<tailnet>.ts.net; required when PHONE_API_HOST is 0.0.0.0
 *   OWNER_DATABASE_URL   the owner's database connection (as pnpm owner:server)
 *   OWNER_BUSINESS_CONFIG, SITE_LINK_SECRET, RESALE_DIR and the OWNER_AGENT_* switches as there.
 *   JOB_PHOTO_DIR        default var/job_photos (as pnpm admin)
 *   PHONE_PAIRING_KEY_FILE  default var/phone_pairing.key (made by the first pnpm phone:pair)
 *   LOG_LEVEL            default info; a failed request is logged by route and error class only
 *   CONNECTIONS_DIR, CONNECTIONS_KEY_FILE, GOOGLE_OAUTH_CLIENT_FILE, QUICKBOOKS_CLIENT_FILE  the
 *                        owner's connections (D-157, src/cli/connections_kit.ts); made by pnpm connect
 *   ONBOARD_WEBSITE, ONBOARD_MODEL_READ  setup's website reading and its model pointers, both off by
 *                        default (src/cli/onboard_kit.ts, D-164)
 *   PHONE_PUSH, EXPO_ACCESS_TOKEN, PHONE_PUSH_EVERY_MS, PHONE_VOICE  push alerts and voice, both off by
 *                        default (src/cli/phone_pushvoice.ts, D-158)
 *   OWNER_ESTIMATE_DRAFTER, OWNER_ESTIMATE_DRAFTER_MODEL  "Draft it for me", off by default
 *                        (src/owner/estimate_drafter.ts, D-166)
 * Pairing codes are made only by `pnpm phone:pair`, which Bobby runs.
 */

import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { createLogger } from "../adapters/logging/logger.js";
import { paymentPortOf } from "../adapters/payments/from_settings.js";
import {
	DEFAULT_PHOTO_DIR,
	FolderPhotoStore,
} from "../adapters/photos/folder.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { EnvError } from "../config/env.js";
import { paymentsSettings } from "../config/payments_env.js";
import { migrationProblems } from "../db/migration_check.js";
import { composeOwner } from "../owner/compose.js";
import { estimateDrafterOf } from "../owner/estimate_drafter.js";
import { buildPhoneApi, PREFIX } from "../owner/phone_api/app.js";
import { allowedHostName, LOOPBACK_HOSTS } from "../owner/phone_api/guard.js";
import {
	pairingKeyPath,
	pairingKeySource,
} from "../owner/phone_api/pairing_key.js";
import { resaleDevices } from "../owner/resale_devices.js";
import { ownerSwitchProblems } from "../owner/switches.js";
import {
	MINUTE_TICK_MS,
	ownerMinuteTick,
} from "../services/owner/minute_tick.js";
import { closeCancelledPages } from "../services/payments/close_pages.js";
import { checkDatabase } from "../services/readiness.js";
import { connectionsKit } from "./connections_kit.js";
import { messagePort } from "./message_port.js";
import { onboardKit } from "./onboard_kit.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { withOwnerStyle } from "./owner_deps.js";
import { resolveOwnerModels } from "./owner_models.js";
import { SHUTDOWN_TIMEOUT_MS, stopOnSignals } from "./phone_api_shutdown.js";
import { DEFAULT_PHONE_API_PORT } from "./phone_devices.js";
import {
	notifierOf,
	type PushVoiceSettings,
	pushVoiceSettings,
	voiceOf,
} from "./phone_pushvoice.js";
import { runCli } from "./run_cli.js";
import { linkSecretProblem, serviceDeps } from "./service_deps.js";

const RESUME_MS = 60_000;

export interface PhoneApiSettings {
	readonly host: string;
	readonly port: number;
	readonly database_url: string;
	readonly business_path: string;
	readonly link_secret: string | undefined;
	/** The names the Host header may carry (FL-161). */
	readonly allowed_hosts: readonly string[];
	readonly pushvoice: PushVoiceSettings;
}

/** Addresses that mean "every interface": no Host name follows from them. */
const EVERY_ADDRESS = new Set(["0.0.0.0", "::"]);

const portOf = (value: string | undefined): number | undefined =>
	value !== undefined &&
	/^\d{1,5}$/.test(value) &&
	Number(value) > 0 &&
	Number(value) < 65_536
		? Number(value)
		: undefined;

/** An IPv4 address or a host name; never a scheme, a path or a port. */
const HOST =
	/^(?:\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)$/i;

/** Every problem by name, never by value. */
export function phoneApiSettings(
	env: Readonly<Record<string, string | undefined>>,
): PhoneApiSettings {
	const problems: string[] = [];
	if (env.NODE_ENV === "production")
		problems.push(
			"NODE_ENV is production: the phone API runs on the owner's computer only",
		);
	const host = env.PHONE_API_HOST || "127.0.0.1";
	if (!HOST.test(host)) problems.push("PHONE_API_HOST is not an address");
	const port = portOf(env.PHONE_API_PORT || String(DEFAULT_PHONE_API_PORT));
	if (port === undefined) problems.push("PHONE_API_PORT is not a port");
	const allowed_hosts: string[] = [...LOOPBACK_HOSTS];
	const named = (env.PHONE_API_ALLOWED_HOSTS ?? "").trim();
	if (named !== "")
		for (const part of named.split(",")) {
			const name = allowedHostName(part);
			if (name === undefined) {
				problems.push(
					"PHONE_API_ALLOWED_HOSTS has a name that is not a host name (comma-separated names, no scheme, port or path)",
				);
				break;
			}
			if (!allowed_hosts.includes(name)) allowed_hosts.push(name);
		}
	if (EVERY_ADDRESS.has(host)) {
		if (named === "")
			problems.push(
				"PHONE_API_ALLOWED_HOSTS is needed when PHONE_API_HOST is 0.0.0.0: name the host the phone uses",
			);
	} else if (HOST.test(host)) {
		const own = allowedHostName(host);
		if (own !== undefined && !allowed_hosts.includes(own))
			allowed_hosts.push(own);
	}
	const database_url = env.OWNER_DATABASE_URL ?? "";
	if (database_url === "") problems.push("OWNER_DATABASE_URL is missing");
	problems.push(...linkSecretProblem(env.SITE_LINK_SECRET));
	problems.push(...ownerSwitchProblems(env));
	const pushvoice = pushVoiceSettings(env);
	problems.push(...pushvoice.problems);
	if (problems.length > 0 || port === undefined) throw new EnvError(problems);
	return {
		host,
		port,
		database_url,
		business_path: env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH,
		link_secret: env.SITE_LINK_SECRET || undefined,
		allowed_hosts,
		pushvoice: pushvoice.settings,
	};
}

async function main(): Promise<void> {
	const settings = phoneApiSettings(process.env);
	const config = loadBusinessConfig(settings.business_path);
	const models = resolveOwnerModels(process.env);
	const handle = await openDatabase({
		...process.env,
		DATABASE_URL: settings.database_url,
		DATABASE_MIGRATE: "off",
	});
	// Re-review R5: a migration that changes only a constraint is invisible to the column gate.
	const behind = await migrationProblems(handle.db);
	if (behind.length > 0) {
		await handle.close();
		throw new EnvError(behind);
	}
	const deps = withOwnerStyle(
		serviceDeps(handle.db, config, settings.link_secret),
	);
	const { surface, runner } = composeOwner({
		deps,
		env: process.env,
		repo: process.cwd(),
		business_file: settings.business_path,
		...(models.llm === undefined ? {} : { llm: models.llm }),
		...(models.cheap_llm === undefined ? {} : { cheap_llm: models.cheap_llm }),
		...(models.off_reason === undefined
			? {}
			: { off_reason: models.off_reason }),
	});
	const onboard = onboardKit(process.env, {
		repo: process.cwd(),
		business_file: settings.business_path,
		llm: models.llm,
	});
	if (onboard.problems.length > 0) {
		await handle.close();
		throw new EnvError([...onboard.problems]);
	}
	// D-181: online payment by link, off unless Bobby set a provider and its key.
	const pay = paymentsSettings(process.env);
	if (pay.problems.length > 0) {
		await handle.close();
		throw new EnvError(pay.problems);
	}
	const payments = paymentPortOf(pay.settings);
	const resale = resaleDevices(process.env, resolve(process.cwd()));
	const logger = createLogger({ level: process.env.LOG_LEVEL || "info" });
	const messages = messagePort(deps);
	const push = notifierOf(
		settings.pushvoice,
		{ services: deps, surface, messages },
		logger,
	);
	const app = buildPhoneApi({
		services: { ...deps, ...resale.devices },
		surface,
		messages,
		random: (size) => new Uint8Array(randomBytes(size)),
		job_photos: new FolderPhotoStore(
			process.env.JOB_PHOTO_DIR || DEFAULT_PHOTO_DIR,
		),
		ready: async () => (await checkDatabase(handle.db)).ok,
		pairing_key: pairingKeySource(pairingKeyPath(process.env)),
		logger,
		push,
		voice: voiceOf(settings.pushvoice),
		drafter: estimateDrafterOf(process.env).drafter,
		connections: connectionsKit(process.env),
		allowed_hosts: settings.allowed_hosts,
		business_file: resolve(settings.business_path),
		website: onboard.website,
		fact_pointer: onboard.fact_pointer,
		practice: onboard.practice,
		payments,
	});
	let resumer: ReturnType<typeof setInterval> | undefined;
	let weekly: ReturnType<typeof setInterval> | undefined;
	stopOnSignals({
		signals: process,
		timeout_ms: SHUTDOWN_TIMEOUT_MS,
		exit: (code) => process.exit(code),
		stderr: (text) => process.stderr.write(text),
		steps: [
			{
				name: "the listener",
				run: async () => {
					if (resumer !== undefined) clearInterval(resumer);
					if (weekly !== undefined) clearInterval(weekly);
					await push?.stop();
					await app.close();
				},
			},
			{ name: "the assistant", run: () => surface.close() },
			{ name: "the database", run: () => handle.close() },
		],
	});
	await app.listen({ host: settings.host, port: settings.port });
	await runner?.resume();
	push?.start(settings.pushvoice.push_every_ms);
	resumer = setInterval(
		() => void runner?.resume().catch(() => undefined),
		RESUME_MS,
	);
	resumer.unref();
	// Each minute: customers' estimate answers are settled (FL-272, D-183), and the weekly brief
	// (D-167) is sent when due, once across every process; off until the owner picks a day.
	// FL-411: pay links cancelled anywhere (the computer, the assistant) have their pages closed.
	weekly = setInterval(() => {
		void ownerMinuteTick(deps).catch(() => undefined);
		void closeCancelledPages(deps, payments).catch(() => undefined);
	}, MINUTE_TICK_MS);
	weekly.unref();
	process.stdout.write(
		`phone API: http://${settings.host}:${settings.port}${PREFIX} (${models.off_reason ?? models.model}); push alerts ${push === undefined ? "off" : "on"}, pay links ${pay.settings.provider}, voice ${settings.pushvoice.voice.kind}. Pair a phone with: pnpm phone:pair\n`,
	);
}

if (isDirectRun(import.meta.url)) await runCli("phone API", main);
