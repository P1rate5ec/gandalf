import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { startLoopback } from "../adapters/oauth/loopback.js";
import { makePkce, makeState } from "../adapters/oauth/pkce.js";
import type { StartLoopback } from "../adapters/oauth/port.js";
import { ensureVaultKey } from "../adapters/oauth/vault_file.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import {
	CATALOG,
	CONNECTIONS,
	type ConnectionName,
	isConnectionName,
} from "../domain/connections/index.js";
import {
	ALL_USES,
	allLocations,
	connect,
} from "../services/connections/connect.js";
import { disconnectConnection } from "../services/connections/disconnect.js";
import type { ConnectionsKit } from "../services/connections/kit.js";
import {
	connectionRow,
	setSettings,
	setUses,
	switchConnection,
} from "../services/connections/records.js";
import { syncConnection } from "../services/connections/sync.js";
import { problemWords, withToken } from "../services/connections/tokens.js";
import { connectionViews } from "../services/connections/views.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	connectionsKit,
	googleClient,
	intuitClient,
	systemRandom,
	vaultPaths,
} from "./connections_kit.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";

/*
 * `pnpm connect`: Bobby's own command for his connections (D-157). Connecting opens nothing by
 * itself: it prints the address of the provider's consent page, which he opens in his browser and
 * signs in to; the answer comes back to a listener on this computer only (127.0.0.1). Every
 * connection is OFF until he turns it on. Usage in USAGE; docs/runbooks/connections.md.
 */

export const USAGE = `usage:
  pnpm connect status
  pnpm connect gmail | calendar | quickbooks | google_business [--uses a,b] [--production]
  pnpm connect google                       (Gmail, then Google Calendar)
  pnpm connect on | off <name>
  pnpm connect uses <name> <use,use>        (narrow or widen within what was granted; "none" turns it off)
  pnpm connect label <gmail label name>     (the one label whose mail is read; default: a label named "Gandalf"; none means nothing is read)
  pnpm connect calendars [<id,id>] [--visits <id>]   (list, or pick busy-time calendars and the visits calendar)
  pnpm connect locations [<accounts/../locations/..>]   (Google reviews: list your businesses, or pick the one whose reviews are read)
  pnpm connect sync [<name>]
  pnpm connect disconnect <name>            (revokes at the provider and deletes what was read)
`;

export interface ConnectContext {
	readonly deps: ServiceDeps;
	readonly kit: ConnectionsKit;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly random: (n: number) => Uint8Array;
	readonly start_loopback: StartLoopback;
	stdout(text: string): void;
	stderr(text: string): void;
}

const CLIENT_HELP: Record<"google" | "intuit", string> = {
	google:
		"No Google OAuth client is set up. Make a Desktop app client in Google Cloud Console, download its JSON, chmod 600 it, and set GOOGLE_OAUTH_CLIENT_FILE to its path (docs/runbooks/connections.md).",
	intuit:
		'No QuickBooks OAuth client is set up. Make an app at developer.intuit.com, add the redirect http://localhost:8765/callback, put {"client_id", "client_secret"} in a file you chmod 600, and set QUICKBOOKS_CLIENT_FILE (docs/runbooks/connections.md).',
};

const CLIENT_PROBLEM: Record<string, string> = {
	unreadable: "the OAuth client file cannot be read",
	insecure_permissions:
		"the OAuth client file may be read by others; chmod 600 it",
	invalid: "the OAuth client file or values are not what the provider gives",
};

function flag(args: string[], name: string): string | undefined {
	const at = args.indexOf(name);
	if (at === -1) return undefined;
	const value = args[at + 1];
	args.splice(at, 2);
	return value;
}

const portOf = (
	value: string | undefined,
	fallback: number,
): number | undefined => {
	const raw = value || String(fallback);
	return /^\d{2,5}$/.test(raw) && Number(raw) > 1023 && Number(raw) < 65536
		? Number(raw)
		: undefined;
};

async function connectOne(
	name: ConnectionName,
	args: string[],
	ctx: ConnectContext,
): Promise<number> {
	const vendor = name === "quickbooks" ? "intuit" : "google";
	const client =
		vendor === "intuit" ? intuitClient(ctx.env) : googleClient(ctx.env);
	if (!client.ok) {
		ctx.stderr(
			`connect: ${client.reason === "missing" ? CLIENT_HELP[vendor] : `${CLIENT_PROBLEM[client.reason]}.`}\n`,
		);
		return 1;
	}
	const production = args.includes("--production");
	const usesText = flag(args, "--uses");
	const uses =
		usesText === undefined
			? ALL_USES(name)
			: usesText
					.split(",")
					.map((u) => u.trim())
					.filter((u) => u !== "");
	const key = ensureVaultKey(vaultPaths(ctx.env).key_path, ctx.random);
	if (!key.ok) {
		ctx.stderr(
			`connect: the connections key cannot be used (${key.reason}). It must be a file only you can read (chmod 600).\n`,
		);
		return 1;
	}
	const redirect_port =
		vendor === "intuit"
			? portOf(ctx.env.QUICKBOOKS_REDIRECT_PORT, 8765)
			: undefined;
	if (vendor === "intuit" && redirect_port === undefined) {
		ctx.stderr("connect: QUICKBOOKS_REDIRECT_PORT is not a port above 1023.\n");
		return 2;
	}
	const spec = CATALOG[name];
	ctx.stdout(
		`Connecting ${spec.title} for: ${uses.join(", ")}.\nOpen this address in your browser, sign in and say yes. It waits five minutes.\n\n`,
	);
	const done = await connect(ctx.deps, ctx.kit, {
		name,
		uses,
		pkce: makePkce(ctx.random),
		state: makeState(ctx.random),
		start_loopback: ctx.start_loopback,
		show: (url) => ctx.stdout(`  ${url}\n\n`),
		...(vendor === "intuit"
			? {
					environment: production
						? ("production" as const)
						: ("sandbox" as const),
				}
			: {}),
		...(redirect_port === undefined ? {} : { redirect_port }),
	});
	if (!done.ok) {
		const words: Record<string, string> = {
			bad_uses: `those uses are not known. ${spec.title} has: ${ALL_USES(name).join(", ")}`,
			not_set_up: CLIENT_HELP[vendor],
			denied: "you said no, or the sign-in stopped. Nothing was connected",
			timeout: "no answer came back in time. Nothing was connected",
			no_company: "QuickBooks did not say which company. Nothing was connected",
			exchange_failed: `the provider did not accept the answer (${done.detail ?? "refused"}). Nothing was connected`,
			no_refresh_token:
				"the provider gave no lasting sign-in. Nothing was connected",
			nothing_granted:
				"none of the permissions asked for were granted. Nothing was connected",
			busy: "another Gandalf program was using the Google sign-in (a disconnect or a refresh). Nothing was saved; run this again in a minute",
		};
		ctx.stderr(`connect: ${words[done.code] ?? "nothing was connected"}.\n`);
		return 1;
	}
	ctx.stdout(
		`${spec.title} is connected${done.row.account === null ? "" : ` (${done.row.account})`} and OFF. Uses: ${done.row.uses.join(", ")}.${
			done.not_granted.length === 0
				? ""
				: ` Not granted: ${done.not_granted.join(", ")}.`
		}\nTurn it on here (pnpm connect on ${name}) or on the phone: More > Connections.\n`,
	);
	return 0;
}

async function status(ctx: ConnectContext): Promise<number> {
	for (const v of await connectionViews(ctx.deps)) {
		const uses = v.uses.filter((u) => u.on).map((u) => u.key);
		ctx.stdout(
			`${v.title}: ${v.state.replace("_", " ")}${v.account === null ? "" : `, ${v.account}`}${uses.length === 0 ? "" : `, uses ${uses.join(", ")}`}${
				v.last_sync_at === null
					? ""
					: `, last read ${v.last_sync_at.toISOString()} (${v.last_sync})`
			}${v.waiting > 0 ? `, ${v.waiting} waiting for your yes` : ""}\n`,
		);
	}
	return 0;
}

const nameArg = (value: string | undefined): ConnectionName | undefined =>
	value !== undefined && isConnectionName(value) ? value : undefined;

export async function runConnect(
	argv: string[],
	ctx: ConnectContext,
): Promise<number> {
	const args = [...argv];
	const command = args.shift();
	if (command === undefined || command === "status") return status(ctx);
	if (command === "google") {
		for (const name of ["gmail", "calendar"] as const) {
			const code = await connectOne(name, [], ctx);
			if (code !== 0) return code;
		}
		return 0;
	}
	if (isConnectionName(command)) return connectOne(command, args, ctx);
	if (command === "on" || command === "off") {
		const name = nameArg(args[0]);
		if (name === undefined || args.length !== 1) return usage(ctx);
		const done = await switchConnection(ctx.deps, name, command === "on");
		if (!done.ok) {
			const why = {
				not_connected: "it is not connected",
				needs_reconnect: "it needs connecting again",
				no_uses: "no use is on",
			}[done.code];
			ctx.stderr(
				`connect: ${CATALOG[name].title} cannot be turned on: ${why}.\n`,
			);
			return 1;
		}
		ctx.stdout(`${CATALOG[name].title} is ${command}.\n`);
		return 0;
	}
	if (command === "uses") {
		const name = nameArg(args[0]);
		if (name === undefined || args.length !== 2) return usage(ctx);
		const list =
			args[1] === "none" ? [] : (args[1] ?? "").split(",").map((u) => u.trim());
		const unknown = list.find((u) => !ALL_USES(name).includes(u));
		if (unknown !== undefined) {
			ctx.stderr(
				`connect: "${unknown}" is not a use of ${CATALOG[name].title} (${ALL_USES(name).join(", ")}).\n`,
			);
			return 2;
		}
		const done = await setUses(ctx.deps, name, list);
		if (!done.ok) {
			ctx.stderr(
				done.code === "not_connected"
					? "connect: it is not connected.\n"
					: `connect: "${done.use}" was not granted; connect again with it: pnpm connect ${name} --uses ${list.join(",")}\n`,
			);
			return 1;
		}
		ctx.stdout(
			`${CATALOG[name].title} uses: ${done.row.uses.join(", ") || "none (off)"}.\n`,
		);
		return 0;
	}
	if (command === "label") {
		const wanted = args.join(" ").trim();
		if (wanted === "") return usage(ctx);
		const labels = await withToken(ctx.deps, ctx.kit, "gmail", (token) =>
			ctx.kit.gmail(token).labels(),
		);
		if (!labels.ok) {
			ctx.stderr(`connect: ${problemWords(labels.code)}\n`);
			return 1;
		}
		const found = labels.value.find(
			(l) => l.name.toLowerCase() === wanted.toLowerCase() || l.id === wanted,
		);
		if (found === undefined) {
			ctx.stderr(
				`connect: there is no label "${wanted}". Labels: ${labels.value.map((l) => l.name).join(", ")}\n`,
			);
			return 1;
		}
		await setSettings(ctx.deps, "gmail", {
			gmail_label: found.id,
			gmail_label_name: found.name,
		});
		ctx.stdout(`Gmail: only mail labelled "${found.name}" is read.\n`);
		return 0;
	}
	if (command === "calendars") {
		const visits = flag(args, "--visits");
		const list = await withToken(ctx.deps, ctx.kit, "calendar", (token) =>
			ctx.kit.calendar(token).calendars(),
		);
		if (!list.ok) {
			ctx.stderr(`connect: ${problemWords(list.code)}\n`);
			return 1;
		}
		if (args.length === 0 && visits === undefined) {
			const row = await connectionRow(ctx.deps.db, "calendar");
			for (const c of list.value)
				ctx.stdout(
					`${c.id}  ${c.name}${c.primary ? " (main)" : ""}${row?.settings.calendars?.includes(c.id) ? " [busy times]" : ""}${row?.settings.write_calendar === c.id ? " [visits]" : ""}\n`,
				);
			return 0;
		}
		const ids =
			args.length === 0
				? undefined
				: (args[0] ?? "")
						.split(",")
						.map((s) => s.trim())
						.filter((s) => s !== "");
		const known = new Map(list.value.map((c) => [c.id, c]));
		const missing = [
			...(ids ?? []),
			...(visits === undefined ? [] : [visits]),
		].find((id) => !known.has(id));
		if (missing !== undefined) {
			ctx.stderr(
				`connect: there is no calendar "${missing}". See: pnpm connect calendars\n`,
			);
			return 1;
		}
		const target = visits === undefined ? undefined : known.get(visits);
		if (target !== undefined && target.access !== "owner") {
			ctx.stderr("connect: visits can only be added to a calendar you own.\n");
			return 1;
		}
		await setSettings(ctx.deps, "calendar", {
			...(ids === undefined ? {} : { calendars: ids }),
			...(target === undefined
				? {}
				: { write_calendar: target.id, write_calendar_name: target.name }),
		});
		ctx.stdout("Google Calendar: saved.\n");
		return 0;
	}
	if (command === "locations") {
		if (args.length > 1) return usage(ctx);
		const list = await withToken(
			ctx.deps,
			ctx.kit,
			"google_business",
			(token) => allLocations(ctx.kit, token),
		);
		if (!list.ok) {
			ctx.stderr(`connect: ${problemWords(list.code)}\n`);
			return 1;
		}
		const row = await connectionRow(ctx.deps.db, "google_business");
		if (args.length === 0) {
			if (list.value.length === 0)
				ctx.stdout(
					"This Google account manages no business profile. Connect with the account that does.\n",
				);
			for (const l of list.value)
				ctx.stdout(
					`${l.name}  ${l.title}${row?.settings.business_location === l.name ? " [picked]" : ""}\n`,
				);
			return 0;
		}
		const found = list.value.find((l) => l.name === args[0]);
		if (found === undefined) {
			ctx.stderr(
				`connect: there is no business "${args[0]}". See: pnpm connect locations\n`,
			);
			return 1;
		}
		await setSettings(ctx.deps, "google_business", {
			business_location: found.name,
			business_location_name: found.title,
		});
		ctx.stdout(`Google reviews: the reviews of "${found.title}" are read.\n`);
		return 0;
	}
	if (command === "sync") {
		const names = args.length === 0 ? [...CONNECTIONS] : [nameArg(args[0])];
		if (names.some((n) => n === undefined)) return usage(ctx);
		for (const name of names as ConnectionName[]) {
			const result = await syncConnection(ctx.deps, ctx.kit, name);
			ctx.stdout(`${CATALOG[name].title}: ${result.note}\n`);
		}
		return 0;
	}
	if (command === "disconnect") {
		const name = nameArg(args[0]);
		if (name === undefined || args.length !== 1) return usage(ctx);
		const done = await disconnectConnection(ctx.deps, ctx.kit, name);
		if (!done.ok && done.code === "busy") {
			ctx.stderr(`connect: ${done.message}\n`);
			return 1;
		}
		if (!done.ok) {
			ctx.stderr("connect: it is not connected.\n");
			return 1;
		}
		ctx.stdout(`${CATALOG[name].title}: ${done.note}\n`);
		return 0;
	}
	return usage(ctx);
}

function usage(ctx: ConnectContext): number {
	ctx.stderr(USAGE);
	return 2;
}

async function main(): Promise<void> {
	// The owner's database connection, as pnpm phone:pair: the connections are the owner's records.
	const url = process.env.OWNER_DATABASE_URL || process.env.DATABASE_URL;
	const handle = await openDatabase(
		{ ...process.env, ...(url === undefined ? {} : { DATABASE_URL: url }) },
		{ profile: "batch" },
	);
	try {
		process.exitCode = await runConnect(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(
					process.env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH,
				),
			},
			kit: connectionsKit(process.env),
			env: process.env,
			random: systemRandom,
			start_loopback: startLoopback,
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("connect", refuseSchemaBehind("connect", main));
