import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { PhotoStore as JobPhotoStore } from "../../adapters/photos/port.js";
import type { VoiceAdapter } from "../../adapters/voice/port.js";
import type { AssistantSurface } from "../../domain/owner_agent/surface.js";
import type { MessagePort } from "../../services/office/approvals_types.js";
import {
	deviceByToken,
	deviceName,
	type PairedDevice,
	type RandomBytes,
	redeemPairingCode,
	revokeDevice,
} from "../../services/owner/phone_pairing.js";
import type { ResaleDeps } from "../../services/resale/common.js";
import type { PushNotifier } from "../push/notifier.js";
import { registerPushVoice } from "./routes_pushvoice.js";
import { registerV1 } from "./routes_v1.js";
import { registerV2 } from "./routes_v2.js";
import { pairBody } from "./schemas.js";
import { problem } from "./shapes.js";

/**
 * The owner's phone API (docs/mobile/api-contract.md): the owner world only (invariant 1), its own
 * listener and port, every route behind a paired device's token except /healthz and /pair. A
 * token is looked up by its SHA-256 (a constant-time compare of digests is the database's index
 * lookup; the token itself is never stored). The phone is a native app: a request that a browser
 * sends from another site (Origin, Sec-Fetch-Site) is refused, so no page can drive it.
 */

/** Every version this server answers, on the one base; `/healthz` names the highest. */
export const API_VERSIONS = [1, 2] as const;
export const API_VERSION = Math.max(...API_VERSIONS);
export const PREFIX = "/m/v1";

export interface PhoneApiDeps {
	/** The owner's services; photos and describer for stock intake (v2). */
	readonly services: ResaleDeps;
	readonly surface: AssistantSurface;
	/** The owner's own service of waiting messages (src/cli/message_port.ts). */
	readonly messages: MessagePort | undefined;
	readonly random: RandomBytes;
	/** Where job photos are kept (JOB_PHOTO_DIR); absent: the job photo routes answer photos_off. */
	readonly job_photos?: JobPhotoStore;
	/** False (or a throw): `/healthz` answers 503 (review n2). Absent: always ready. */
	readonly ready?: () => Promise<boolean>;
	/**
	 * The owner's pairing key (src/owner/phone_api/pairing_key.ts), read when a phone pairs.
	 * Undefined: no key yet, so no code can match and pairing is refused.
	 */
	readonly pairing_key: () => Uint8Array | undefined;
	/**
	 * Where a failed request is noted (review n1): the route, the error's class and code only, never
	 * a header, a token, a body or a message.
	 */
	readonly logger?: PhoneApiLogger;
	/** Push alerts (PHONE_PUSH=expo); absent: tokens are kept but nothing is sent (D-158). */
	readonly push?: PushNotifier | undefined;
	/** Speech for the phone's hold-to-talk (PHONE_VOICE); absent: voice is off (D-158). */
	readonly voice?: VoiceAdapter | undefined;
}

/** The one call of the logger (pino's, from src/adapters/logging) the phone API makes. */
export interface PhoneApiLogger {
	error(fields: Record<string, unknown>, message: string): void;
}

/** What each route handler gets. */
export type PhoneContext = PhoneApiDeps;

declare module "fastify" {
	interface FastifyRequest {
		device?: PairedDevice;
	}
}

const HEADERS: Readonly<Record<string, string>> = {
	"cache-control": "no-store",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"x-frame-options": "DENY",
	"content-security-policy": "default-src 'none'; frame-ancestors 'none'",
	"cross-origin-resource-policy": "same-origin",
};

/** Max upload for a photo (v2 stock intake). */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

export const send = (
	reply: FastifyReply,
	status: number,
	error: string,
	message: string,
) => reply.code(status).send(problem(error, message));

export function buildPhoneApi(deps: PhoneApiDeps): FastifyInstance {
	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: 64 * 1024,
	});
	app.removeContentTypeParser("text/plain");
	const OPEN = new Set([`${PREFIX}/healthz`, `${PREFIX}/pair`]);
	app.addHook("onRequest", async (req, reply) => {
		for (const [name, value] of Object.entries(HEADERS))
			reply.header(name, value);
		const site = req.headers["sec-fetch-site"];
		if (
			req.headers.origin !== undefined ||
			(site !== undefined && site !== "none")
		)
			return send(
				reply,
				403,
				"refused",
				"This address is for the paired phone app only.",
			);
		const path = req.url.split("?")[0] ?? "";
		if (OPEN.has(path)) return;
		const given = /^Bearer ([A-Za-z0-9_-]{16,128})$/.exec(
			req.headers.authorization ?? "",
		)?.[1];
		const device =
			given === undefined
				? undefined
				: await deviceByToken(deps.services, given);
		if (device === undefined)
			return send(
				reply,
				401,
				"unpaired",
				"This phone is not paired. Pair it again from the computer.",
			);
		req.device = device;
	});
	app.setNotFoundHandler((_req, reply) =>
		send(reply, 404, "not_found", "There is nothing here."),
	);
	app.setErrorHandler((error, req, reply) => {
		const status = (error as { statusCode?: number }).statusCode ?? 500;
		const code = (error as { code?: unknown } | null)?.code;
		const client = status >= 400 && status < 500;
		if (!client)
			deps.logger?.error(
				{
					event: "phone_api_request_failed",
					// The route's pattern (`/m/v1/jobs/:id`), never the address asked for.
					route: req.routeOptions.url ?? "unmatched",
					method: req.method,
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
					...(typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(code)
						? { error_code: code }
						: {}),
				},
				"phone API request failed",
			);
		return client
			? send(reply, status, "bad_request", "The request was not understood.")
			: send(
					reply,
					500,
					"failed",
					"Something went wrong on the computer. Try again.",
				);
	});

	app.get(`${PREFIX}/healthz`, async (_req, reply) => {
		const ready =
			deps.ready === undefined
				? true
				: await deps.ready().then(
						(answer) => answer === true,
						() => false,
					);
		return reply.code(ready ? 200 : 503).send({
			ok: ready,
			version: API_VERSION,
			versions: API_VERSIONS,
		});
	});
	app.post(`${PREFIX}/pair`, async (req, reply) => {
		const body = pairBody.safeParse(req.body);
		// A name that is not one is the phone's mistake, not a try at the code: it never counts
		// toward the lockout (review m5).
		if (!body.success || deviceName(body.data.device_name) === undefined)
			return send(
				reply,
				400,
				"bad_request",
				"Send the code and the phone's name (1 to 60 characters).",
			);
		const paired = await redeemPairingCode(
			deps.services,
			body.data,
			deps.random,
			deps.pairing_key(),
		);
		if (!paired.ok && paired.error.code === "bad_name")
			return send(
				reply,
				400,
				"bad_request",
				"Send the code and the phone's name (1 to 60 characters).",
			);
		if (!paired.ok)
			return send(
				reply,
				403,
				"pair_refused",
				"That code is wrong, used, expired or locked. Run pnpm phone:pair on the computer for a new one.",
			);
		return paired.value;
	});
	// The phone unpairs itself (review n4): its own token stops working at once.
	app.post(`${PREFIX}/unpair`, async (req, reply) => {
		const device = req.device;
		if (device === undefined)
			return send(
				reply,
				401,
				"unpaired",
				"This phone is not paired. Pair it again from the computer.",
			);
		const done = await revokeDevice(deps.services, device.id, {
			by_phone: true,
		});
		if (!done.ok)
			return send(
				reply,
				401,
				"unpaired",
				"This phone is not paired. Pair it again from the computer.",
			);
		return { unpaired: true as const };
	});
	const ctx: PhoneContext = deps;
	app.register(
		async (scoped) => {
			registerV1(scoped, ctx);
			registerV2(scoped, ctx);
			registerPushVoice(scoped, ctx);
		},
		{ prefix: PREFIX },
	);
	return app;
}
