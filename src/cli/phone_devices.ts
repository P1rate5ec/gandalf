/**
 * `pnpm phone:pair [--url <base url>]`, `pnpm phone:devices`, `pnpm phone:unpair <device id>`: the
 * owner's paired phones. A pairing code is made only by Bobby (CLAUDE.md invariant 12): by
 * `pnpm phone:pair`, which he runs, or by the "Pair a phone" button on his own assistant page
 * (`makePairingOffer`, wired by `pnpm owner:server`, behind that page's token; D-175). The code is
 * shown once, with its QR, and is stored only as an HMAC under the
 * owner's pairing key (PHONE_PAIRING_KEY_FILE, default var/phone_pairing.key, made 0600 on the first
 * pair; never printed); a device token is never printed or stored. The database is
 * OWNER_DATABASE_URL (or DATABASE_URL).
 */
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { parseArgs } from "node:util";
import { encode, renderUnicodeCompact } from "uqr";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import {
	ensurePairingKey,
	type PairingKeyFailure,
	pairingKeyPath,
} from "../owner/phone_api/pairing_key.js";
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

/** An address of this machine or a private network, as a real IPv4 literal: [network, prefix length]. */
const PRIVATE_V4: readonly (readonly [number, number])[] = [
	[ipv4(127, 0, 0, 0), 8],
	[ipv4(10, 0, 0, 0), 8],
	[ipv4(172, 16, 0, 0), 12],
	[ipv4(192, 168, 0, 0), 16],
	// Tailscale's shared range (RFC 6598), not all of 100/8 (review m1).
	[ipv4(100, 64, 0, 0), 10],
];

function ipv4(a: number, b: number, c: number, d: number): number {
	return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

/** True only for an IPv4 literal (four decimal parts, no other form) in one of PRIVATE_V4. */
export function isPrivateIpv4(host: string): boolean {
	if (isIP(host) !== 4) return false;
	const parts = host.split(".").map(Number);
	if (parts.length !== 4) return false;
	const [a, b, c, d] = parts as [number, number, number, number];
	const n = ipv4(a, b, c, d);
	return PRIVATE_V4.some(([net, bits]) => {
		const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
		return (n & mask) >>> 0 === net;
	});
}

/**
 * The address the phone will call: https anywhere; plain http only to exactly `localhost` or a
 * private IPv4 literal (PRIVATE_V4). A host name that only starts like one (`10.evil.example`) is
 * a host name, and needs https. No user name or password, query or fragment.
 */
export function pairingUrl(
	given: string | undefined,
	env: PhoneDevicesContext["env"],
): string | undefined {
	const raw =
		given ??
		env.PHONE_API_PUBLIC_URL ??
		`http://127.0.0.1:${env.PHONE_API_PORT || DEFAULT_PHONE_API_PORT}/m/v1`;
	// WHATWG URL drops an empty userinfo (`http://@host`): refuse any `@` before the path.
	if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(raw)) return undefined;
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
	const local = url.hostname === "localhost" || isPrivateIpv4(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
		return undefined;
	return url.toString().replace(/\/$/, "");
}

/** Why the pairing key cannot be used; the file's name, never its contents. */
const KEY_WORDS: Readonly<Record<PairingKeyFailure, string>> = {
	missing: "the pairing key could not be made (PHONE_PAIRING_KEY_FILE).",
	unreadable:
		"the pairing key file cannot be read or made (PHONE_PAIRING_KEY_FILE).",
	invalid:
		"the pairing key file is not a key. Move it away and run pnpm phone:pair again; phones already paired keep working.",
	insecure_permissions:
		"the pairing key file may be read by others. Run chmod 600 on it (PHONE_PAIRING_KEY_FILE).",
};

export function pairingText(url: string, code: string): string {
	return `gandalf-pair:v1?url=${encodeURIComponent(url)}&code=${code}`;
}

/** A fresh pairing code as the owner's page shows it: the QR's modules, the code to type, the address. */
export type PairingOffer =
	| {
			readonly ok: true;
			readonly url: string;
			/** `ABCD-EFGH`, as the app takes it typed. */
			readonly code: string;
			readonly expires_at: string;
			/** The QR of `pairingText(url, code)`: rows of dark (true) and light modules, no quiet zone. */
			readonly qr: readonly (readonly boolean[])[];
	  }
	| { readonly ok: false; readonly problem: string };

/**
 * Makes one pairing code for the owner's page (the same code, key and address rules as
 * `pnpm phone:pair`). The address is PHONE_API_PUBLIC_URL, else this machine's phone API.
 */
export async function makePairingOffer(
	deps: ServiceDeps,
	random: RandomBytes,
	env: PhoneDevicesContext["env"],
): Promise<PairingOffer> {
	const url = pairingUrl(undefined, env);
	if (url === undefined)
		return {
			ok: false,
			problem:
				"PHONE_API_PUBLIC_URL must be https, or http on this machine or your own network, and end in /m/v1.",
		};
	const key = ensurePairingKey(pairingKeyPath(env), random);
	if (!key.ok) return { ok: false, problem: KEY_WORDS[key.reason] };
	const { code, expires_at } = await createPairingCode(deps, random, key.key);
	return {
		ok: true,
		url,
		code: `${code.slice(0, 4)}-${code.slice(4)}`,
		expires_at: expires_at.toISOString(),
		qr: encode(pairingText(url, code), { border: 0 }).data,
	};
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
		const key = ensurePairingKey(pairingKeyPath(ctx.env), ctx.random);
		if (!key.ok) {
			ctx.stderr(`phone:pair: ${KEY_WORDS[key.reason]}\n`);
			return 1;
		}
		const { code, expires_at } = await createPairingCode(
			ctx.deps,
			ctx.random,
			key.key,
		);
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
