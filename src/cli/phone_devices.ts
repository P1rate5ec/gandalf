/**
 * `pnpm phone:pair [--url <base url>]`, `pnpm phone:devices`, `pnpm phone:unpair <device id>`: the
 * owner's paired phones. Only these commands, which Bobby runs, make a pairing code (CLAUDE.md
 * invariant 12). The code is printed once, with its QR, and is stored only as a digest; a device
 * token is never printed or stored. The database is OWNER_DATABASE_URL (or DATABASE_URL).
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { renderUnicodeCompact } from "uqr";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	createPairingCode,
	listDevices,
	type RandomBytes,
	revokeDevice,
} from "../services/owner/phone_pairing.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";

/** The phone API's port unless PHONE_API_PORT says another. */
export const DEFAULT_PHONE_API_PORT = 4340;

export type PhoneCommand = "pair" | "devices" | "unpair";

export interface PhoneDevicesContext {
	readonly deps: ServiceDeps;
	readonly random: RandomBytes;
	readonly env: Readonly<Record<string, string | undefined>>;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = {
	pair: "usage: pnpm phone:pair [--url https://<computer>/m/v1]\n",
	devices: "usage: pnpm phone:devices\n",
	unpair: "usage: pnpm phone:unpair <device id>\n",
} as const;

/** The address the phone will call: https anywhere, http only on this machine or a private network. */
export function pairingUrl(
	given: string | undefined,
	env: PhoneDevicesContext["env"],
): string | undefined {
	const raw =
		given ??
		env.PHONE_API_PUBLIC_URL ??
		`http://127.0.0.1:${env.PHONE_API_PORT || DEFAULT_PHONE_API_PORT}/m/v1`;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return undefined;
	}
	if (
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== ""
	)
		return undefined;
	if (!url.pathname.replace(/\/$/, "").endsWith("/m/v1")) return undefined;
	const local =
		/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.|localhost$)/.test(
			url.hostname,
		);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
		return undefined;
	return url.toString().replace(/\/$/, "");
}

export function pairingText(url: string, code: string): string {
	return `gandalf-pair:v1?url=${encodeURIComponent(url)}&code=${code}`;
}

export async function runPhoneDevices(
	command: PhoneCommand,
	argv: string[],
	ctx: PhoneDevicesContext,
): Promise<number> {
	let values: { url?: string | undefined };
	let positionals: string[];
	try {
		({ values, positionals } = parseArgs({
			args: argv,
			options: { url: { type: "string" } },
			allowPositionals: true,
			strict: true,
		}));
	} catch {
		ctx.stderr(USAGE[command]);
		return 2;
	}
	if (command === "pair") {
		const url = pairingUrl(values.url, ctx.env);
		if (positionals.length > 0 || url === undefined) {
			ctx.stderr(
				`${USAGE.pair}The address must be https, or http on this machine or your own network, and end in /m/v1.\n`,
			);
			return 2;
		}
		const { code, expires_at } = await createPairingCode(ctx.deps, ctx.random);
		ctx.stdout(`${renderUnicodeCompact(pairingText(url, code))}\n`);
		ctx.stdout(
			`Scan this with the Gandalf app, or type the code: ${code.slice(0, 4)}-${code.slice(4)}\n` +
				`Address: ${url}\nThe code works once, until ${expires_at.toISOString()} (10 minutes). Five wrong tries lock it.\n`,
		);
		return 0;
	}
	if (command === "devices") {
		if (positionals.length > 0 || values.url !== undefined) {
			ctx.stderr(USAGE.devices);
			return 2;
		}
		const rows = await listDevices(ctx.deps);
		if (rows.length === 0) ctx.stdout("No phones paired.\n");
		for (const row of rows)
			ctx.stdout(
				`${row.id}  ${JSON.stringify(row.name)}  paired ${row.created_at.toISOString()}  ` +
					`last seen ${row.last_seen_at?.toISOString() ?? "never"}  ` +
					`${row.revoked_at === null ? "active" : `unpaired ${row.revoked_at.toISOString()}`}\n`,
			);
		return 0;
	}
	const [id, ...rest] = positionals;
	if (id === undefined || rest.length > 0 || values.url !== undefined) {
		ctx.stderr(USAGE.unpair);
		return 2;
	}
	const done = await revokeDevice(ctx.deps, id);
	if (!done.ok) {
		ctx.stderr(
			done.error.code === "already"
				? "phone:unpair: that phone was already unpaired.\n"
				: "phone:unpair: no such phone. See pnpm phone:devices.\n",
		);
		return 1;
	}
	ctx.stdout("phone:unpair: done. That phone's token no longer works.\n");
	return 0;
}

async function main(): Promise<void> {
	const [command, ...argv] = process.argv.slice(2);
	if (command !== "pair" && command !== "devices" && command !== "unpair") {
		process.stderr.write(`${USAGE.pair}${USAGE.devices}${USAGE.unpair}`);
		process.exitCode = 2;
		return;
	}
	const url = process.env.OWNER_DATABASE_URL || process.env.DATABASE_URL;
	const handle = await openDatabase(
		{ ...process.env, ...(url === undefined ? {} : { DATABASE_URL: url }) },
		{ profile: "batch" },
	);
	try {
		process.exitCode = await runPhoneDevices(command, argv, {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(
					process.env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH,
				),
			},
			random: (size) => new Uint8Array(randomBytes(size)),
			env: process.env,
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("phone", refuseSchemaBehind("phone", main));
