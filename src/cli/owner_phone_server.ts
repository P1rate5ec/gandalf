/**
 * `pnpm owner:phone`: the owner's paired phone talks to his assistant (D-140, plan 2026-11-30
 * Task 5; docs/phone/contract.md). Owner world only (invariant 1): its own port, its own
 * database connection, nothing of the public receptionist. It binds 127.0.0.1; the phone reaches
 * it only through `tailscale serve`, which Bobby sets up, and every request must name the
 * configured host exactly (OWNER_PHONE_HOST). Only Bobby pairs a phone (`pnpm owner:pair`).
 */
import { VoiceboxVoice } from "../adapters/voice/voicebox.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { EnvError } from "../config/env.js";
import { composeOwner } from "../owner/compose.js";
import { buildPhoneApp } from "../owner/phone/app.js";
import { ownerSwitchProblems } from "../owner/switches.js";
import { decidePhoneApproval } from "../services/owner/agent_approval_decision.js";
import { phoneApprovalRequest } from "../services/owner/agent_approvals.js";
import {
	catalogQuery,
	completePairing,
	deviceBySecret,
} from "../services/owner/phone_devices.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { resolveOwnerModels } from "./owner_models.js";
import { runCli } from "./run_cli.js";
import { linkSecretProblem, serviceDeps } from "./service_deps.js";

const RESUME_MS = 60_000;
const BIND = "127.0.0.1";

export interface OwnerPhoneSettings {
	readonly port: number;
	/** The exact Host the phone sends (the tailnet name `tailscale serve` answers on). */
	readonly host: string;
	readonly database_url: string;
	readonly voicebox_port: number | undefined;
	readonly business_path: string;
	readonly link_secret: string | undefined;
}

const portOf = (value: string | undefined): number | undefined =>
	value !== undefined &&
	/^\d{1,5}$/.test(value) &&
	Number(value) > 0 &&
	Number(value) < 65_536
		? Number(value)
		: undefined;

/** Every problem by name, never by value. */
export function ownerPhoneSettings(
	env: Readonly<Record<string, string | undefined>>,
): OwnerPhoneSettings {
	const problems: string[] = [];
	if (env.NODE_ENV === "production")
		problems.push("NODE_ENV is production: the phone server is local only");
	const host = env.OWNER_PHONE_HOST ?? "";
	if (!/^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(host))
		problems.push("OWNER_PHONE_HOST is missing or not a host name");
	const database_url = env.OWNER_DATABASE_URL ?? "";
	if (database_url === "") problems.push("OWNER_DATABASE_URL is missing");
	const port = portOf(env.OWNER_PHONE_PORT || "4330");
	if (port === undefined) problems.push("OWNER_PHONE_PORT is not a port");
	const voicebox_port = portOf(env.VOICEBOX_PORT);
	if (env.VOICEBOX_PORT && voicebox_port === undefined)
		problems.push("VOICEBOX_PORT is not a port");
	problems.push(...linkSecretProblem(env.SITE_LINK_SECRET));
	problems.push(...ownerSwitchProblems(env));
	if (problems.length > 0 || port === undefined) throw new EnvError(problems);
	return {
		port,
		host,
		database_url,
		voicebox_port,
		business_path: env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH,
		link_secret: env.SITE_LINK_SECRET || undefined,
	};
}

/** The tables a row in which is a way to approve as the owner (migration 0020). */
const PHONE_TABLES = ["phone_devices", "phone_pair_codes"] as const;

/**
 * For each phone table, every role that can INSERT or UPDATE it (by table or column grant, by
 * PUBLIC, through any role it belongs to, with or without inheritance, or through
 * pg_write_all_data), except the table's owner, superusers and the predefined pg_ roles.
 */
const WRITERS_SQL = `
select c.relname::text as table_name,
  coalesce((
    select array_agg(r.rolname::text order by r.rolname)
    from pg_roles r
    where not r.rolsuper
      and r.oid <> c.relowner
      and left(r.rolname, 3) <> 'pg_'
      and exists (
        select 1 from pg_roles m
        where pg_has_role(r.oid, m.oid, 'MEMBER')
          and (has_any_column_privilege(m.oid, c.oid, 'INSERT')
            or has_any_column_privilege(m.oid, c.oid, 'UPDATE'))
      )
  ), array[]::text[]) as writers
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p')
  and c.relname in (${PHONE_TABLES.map((t) => `'${t}'`).join(", ")})
order by c.relname`;

/**
 * Security review MINOR-3: until `pnpm db:grant-runtime` is re-run after migration 0020, the
 * default privileges can give the public or office role INSERT and UPDATE on the phone tables,
 * and with that a public-world SQL compromise could plant a device key and sign tier-2
 * approvals. The refusal names each such role (never a value); undefined only when no role but
 * the owner can write them. Fails closed: a query that throws or answers an unexpected shape is
 * a refusal.
 */
export async function phoneWritersProblem(
	query: (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>,
): Promise<string | undefined> {
	const unreadable =
		"owner:phone: could not check who can write the phone tables; refusing to start";
	let rows: Record<string, unknown>[];
	try {
		rows = await query(WRITERS_SQL, []);
	} catch {
		return unreadable;
	}
	if (!Array.isArray(rows) || rows.length !== PHONE_TABLES.length)
		return unreadable;
	const found: string[] = [];
	for (const [index, table] of PHONE_TABLES.entries()) {
		const row = rows[index];
		const writers = row?.writers;
		if (
			row?.table_name !== table ||
			!Array.isArray(writers) ||
			!writers.every((name) => typeof name === "string")
		)
			return unreadable;
		for (const name of writers as string[])
			found.push(`${name} can write ${table}`);
	}
	if (found.length === 0) return undefined;
	return `owner:phone: a role other than the owner can write the phone tables (${found.join("; ")}); run pnpm db:grant-runtime for the public and office roles, then start again`;
}

async function main(): Promise<void> {
	const settings = ownerPhoneSettings(process.env);
	const config = loadBusinessConfig(settings.business_path);
	const models = resolveOwnerModels(process.env);
	// The brain (or pnpm db:migrate) migrates; this process refuses a schema that is behind.
	const handle = await openDatabase({
		...process.env,
		DATABASE_URL: settings.database_url,
		DATABASE_MIGRATE: "off",
	});
	const deps = serviceDeps(handle.db, config, settings.link_secret);
	const problem = await phoneWritersProblem(catalogQuery(deps));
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
	const app = buildPhoneApp(
		{
			deviceBySecret: (secret) => deviceBySecret(deps, secret),
			surface,
			...(settings.voicebox_port === undefined
				? {}
				: {
						voice: new VoiceboxVoice({
							baseUrl: `http://127.0.0.1:${settings.voicebox_port}`,
						}),
					}),
			pair: (input) => completePairing(deps, input),
			decide: async (input) => {
				const done = await decidePhoneApproval(deps, input);
				return done.ok
					? { ok: true, state: done.value.state }
					: { ok: false, code: done.error.code };
			},
			approvalFor: (approval_id, device_id) =>
				phoneApprovalRequest(deps, approval_id, device_id),
		},
		{ host: settings.host },
	);
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			void app
				.close()
				.then(() => surface.close())
				.then(() => handle.close())
				.finally(() => process.exit(0));
		});
	await app.listen({ host: BIND, port: settings.port });
	await runner?.resume();
	setInterval(
		() => void runner?.resume().catch(() => undefined),
		RESUME_MS,
	).unref();
	process.stdout.write(
		`owner phone server: http://${BIND}:${settings.port} for Host ${settings.host} (${models.off_reason ?? models.model})\n`,
	);
}

if (isDirectRun(import.meta.url)) await runCli("owner phone server", main);
