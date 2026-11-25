import { createHash, createHmac, randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Clock } from "../../adapters/clock/port.js";
import { sameSecret } from "../shared/constant_time.js";

/*
 * A visitor is one random cookie and nothing more: no login, no tracking, gone in a day. Only a
 * page with a form or the chat sets it. Everything the server makes for a visitor (form tokens,
 * the chat's conversation id, what waits for their yes) is bound to it.
 */

const DAY_S = 86_400;
const VALUE = /^[A-Za-z0-9_-]{43}$/;
/** A form filled in faster than this was not read. */
export const MIN_FILL_MS = 3_000;
export const FORM_LIFE_MS = 12 * 60 * 60_000;

export type FormCheck = "ok" | "too_fast" | "expired" | "not_ours";

function cookies(header: string | undefined): Map<string, string> {
	const out = new Map<string, string>();
	for (const part of (header ?? "").split(";")) {
		const at = part.indexOf("=");
		if (at > 0) out.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
	}
	return out;
}

export class Visitors {
	private readonly key: Buffer;
	private readonly name: string;

	constructor(
		private readonly clock: Clock,
		private readonly https: boolean,
		key: Buffer = randomBytes(32),
	) {
		this.key = key;
		this.name = https ? "__Host-visitor" : "visitor";
	}

	/** The visitor's value, or undefined when they have none (or one this server did not make). */
	of(request: FastifyRequest): string | undefined {
		const value = cookies(request.headers.cookie).get(this.name);
		return value !== undefined && VALUE.test(value) ? value : undefined;
	}

	/** The visitor's value, made and set now when they have none. */
	ensure(request: FastifyRequest, reply: FastifyReply): string {
		const known = this.of(request);
		if (known !== undefined) return known;
		const value = randomBytes(32).toString("base64url");
		reply.header(
			"set-cookie",
			`${this.name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAY_S}${this.https ? "; Secure" : ""}`,
		);
		return value;
	}

	private mac(visitor: string, words: string): string {
		return createHmac("sha256", this.key)
			.update(`${visitor}\u0000${words}`)
			.digest("base64url");
	}

	/** The hidden token of a form: whose it is, which form, and when it was handed out. */
	formToken(visitor: string, form: string): string {
		const at = this.clock.now().getTime().toString(36);
		return `${at}.${this.mac(visitor, `form ${form} ${at}`)}`;
	}

	/**
	 * The word that a page showed this visitor exactly these values to confirm. A confirmation
	 * that carries other values, or another visitor's, does not match.
	 */
	readBack(visitor: string, values: readonly string[]): string {
		return this.mac(visitor, `read-back ${JSON.stringify(values)}`);
	}

	agreesTo(
		visitor: string,
		values: readonly string[],
		given: string | undefined,
	): boolean {
		return (
			given !== undefined && sameSecret(given, this.readBack(visitor, values))
		);
	}

	checkForm(visitor: string, form: string, token: string): FormCheck {
		const dot = token.indexOf(".");
		const at = token.slice(0, Math.max(0, dot));
		if (!/^[0-9a-z]{1,12}$/.test(at)) return "not_ours";
		if (
			!sameSecret(token.slice(dot + 1), this.mac(visitor, `form ${form} ${at}`))
		)
			return "not_ours";
		const age = this.clock.now().getTime() - Number.parseInt(at, 36);
		if (age < MIN_FILL_MS) return "too_fast";
		return age > FORM_LIFE_MS ? "expired" : "ok";
	}
}

/** An id the server derives from the visitor's secret value: unguessable, and theirs alone. */
export function visitorId(visitor: string, what: string): string {
	return createHash("sha256")
		.update(`${what}\u0000${visitor}`)
		.digest("base64url");
}
