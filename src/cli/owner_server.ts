/**
 * `pnpm owner:server`: the owner's assistant by voice and text, on this machine only. Its own
 * port, its own token and its own database connection (invariant 1): nothing of the public
 * receptionist is loaded here. See docs/sessions/2026-11-24-owner-agent.md for the settings.
 */
import { VoiceboxVoice } from "../adapters/voice/voicebox.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { EnvError } from "../config/env.js";
import type { DatabaseHandle } from "../db/handle.js";
import { composeOwner } from "../owner/compose.js";
import { dayTimes, OwnerDay, sayBriefing } from "../owner/day.js";
import { buildOwnerApp, MIN_TOKEN } from "../owner/http/app.js";
import { seedReadyMade } from "../owner/ready_made.js";
import { ownerSwitchProblems } from "../owner/switches.js";
import { catalogQuery } from "../services/owner/phone_devices.js";
import { phoneWritersProblem } from "../services/owner/phone_writers.js";
import { checkDatabase } from "../services/readiness.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { resolveOwnerModels } from "./owner_models.js";
import { runCli } from "./run_cli.js";
import { linkSecretProblem, serviceDeps } from "./service_deps.js";

const RESUME_MS = 60_000;
/** Reminders, standing tasks and the briefing are looked at this often. */
const DAY_MS = 15_000;

export interface OwnerServerSettings {
	readonly port: number;
	readonly token: string;
	readonly database_url: string;
	readonly voicebox_port: number | undefined;
	readonly business_path: string;
	/** The key of the booking links, the same as the website's. */
	readonly link_secret: string | undefined;
	readonly briefing_at?: string;
	readonly debrief_at?: string;
}

const portOf = (value: string | undefined): number | undefined =>
	value !== undefined &&
	/^\d{1,5}$/.test(value) &&
	Number(value) > 0 &&
	Number(value) < 65_536
		? Number(value)
		: undefined;

/** Every problem by name, never by value. */
export function ownerServerSettings(
	env: Readonly<Record<string, string | undefined>>,
): OwnerServerSettings {
	const problems: string[] = [];
	if (env.NODE_ENV === "production")
		problems.push("NODE_ENV is production: the owner server is local only");
	const token = env.OWNER_API_TOKEN ?? "";
	if (token.length < MIN_TOKEN)
		problems.push(`OWNER_API_TOKEN needs at least ${MIN_TOKEN} characters`);
	if (env.BRAIN_API_TOKEN !== undefined && env.BRAIN_API_TOKEN === token)
		problems.push("OWNER_API_TOKEN must not be the brain's token");
	const database_url = env.OWNER_DATABASE_URL ?? "";
	if (database_url === "") problems.push("OWNER_DATABASE_URL is missing");
	const port = portOf(env.OWNER_PORT || "4320");
	if (port === undefined) problems.push("OWNER_PORT is not a port");
	const voicebox_port = portOf(env.VOICEBOX_PORT);
	if (env.VOICEBOX_PORT && voicebox_port === undefined)
		problems.push("VOICEBOX_PORT is not a port");
	problems.push(...linkSecretProblem(env.SITE_LINK_SECRET));
	problems.push(...ownerSwitchProblems(env));
	const times = dayTimes(env, problems);
	if (problems.length > 0 || port === undefined) throw new EnvError(problems);
	return {
		port,
		token,
		database_url,
		voicebox_port,
		business_path: env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH,
		link_secret: env.SITE_LINK_SECRET || undefined,
		...times,
	};
}

/** What a test may put in place of the real thing (F3); `runCli` passes none. */
export interface OwnerServerSeams {
	readonly openDatabase?: (
		env: Readonly<Record<string, string | undefined>>,
	) => Promise<DatabaseHandle>;
}

/**
 * Starts the owner server. It refuses to start (EnvError, the database closed, nothing listening)
 * when a role other than the owner can write the phone tables, or when that cannot be checked.
 */
export async function main(seams: OwnerServerSeams = {}): Promise<void> {
	const settings = ownerServerSettings(process.env);
	const config = loadBusinessConfig(settings.business_path);
	const models = resolveOwnerModels(process.env);
	// The brain (or pnpm db:migrate) migrates; this process refuses a schema that is behind.
	const handle = await (seams.openDatabase ?? openDatabase)({
		...process.env,
		DATABASE_URL: settings.database_url,
		DATABASE_MIGRATE: "off",
	});
	const deps = serviceDeps(handle.db, config, settings.link_secret);
	// D-147 rule 3: the spoken yes for tier 2 is decided here (src/owner/surface.ts), and a row in
	// phone_devices is what ends it, so no role but the owner may write those tables.
	const problem = await phoneWritersProblem(catalogQuery(deps), "owner:server");
	if (problem !== undefined) {
		await handle.close();
		throw new EnvError([problem]);
	}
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
	let pages = 0;
	const app = buildOwnerApp({
		host: `127.0.0.1:${settings.port}`,
		token: settings.token,
		surface,
		model: models.model,
		ready: async () => (await checkDatabase(handle.db)).ok,
		brief: (kind) => sayBriefing(deps, kind),
		on_pages: (open) => {
			pages = open;
		},
		...(settings.voicebox_port === undefined
			? {}
			: {
					voice: new VoiceboxVoice({
						baseUrl: `http://127.0.0.1:${settings.voicebox_port}`,
					}),
				}),
	});
	// One child closing at a time: the page, the agents, then the database.
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			void app
				.close()
				.then(() => surface.close())
				.then(() => handle.close())
				.finally(() => process.exit(0));
		});
	await seedReadyMade(deps);
	await app.listen({ host: "127.0.0.1", port: settings.port });
	await runner?.resume();
	setInterval(
		() => void runner?.resume().catch(() => undefined),
		RESUME_MS,
	).unref();
	const day = new OwnerDay({
		deps,
		pages_open: () => pages,
		...(runner === undefined ? {} : { runner }),
		...(settings.briefing_at === undefined
			? {}
			: { briefing_at: settings.briefing_at }),
		...(settings.debrief_at === undefined
			? {}
			: { debrief_at: settings.debrief_at }),
	});
	setInterval(() => void day.tick().catch(() => undefined), DAY_MS).unref();
	process.stdout.write(
		`owner server: http://127.0.0.1:${settings.port} (${models.off_reason ?? models.model})\n`,
	);
}

if (isDirectRun(import.meta.url)) await runCli("owner server", () => main());
