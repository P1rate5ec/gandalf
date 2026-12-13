import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { PhotoStore as JobPhotoStore } from "../../adapters/photos/port.js";
import type { AssistantSurface } from "../../domain/owner_agent/surface.js";
import type { MessagePort } from "../../services/office/approvals_types.js";
import {
	deviceByToken,
	type PairedDevice,
	type RandomBytes,
	redeemPairingCode,
} from "../../services/owner/phone_pairing.js";
import type { ResaleDeps } from "../../services/resale/common.js";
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
	readonly ready?: () => Promise<boolean>;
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
	app.setErrorHandler((error, _req, reply) => {
		const status = (error as { statusCode?: number }).statusCode ?? 500;
		return status >= 400 && status < 500
			? send(reply, status, "bad_request", "The request was not understood.")
			: send(
					reply,
					500,
					"failed",
					"Something went wrong on the computer. Try again.",
				);
	});

	app.get(`${PREFIX}/healthz`, async () => ({
		ok: true,
		version: API_VERSION,
		versions: API_VERSIONS,
	}));
	app.post(`${PREFIX}/pair`, async (req, reply) => {
		const body = pairBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the code and the phone's name.",
			);
		const paired = await redeemPairingCode(
			deps.services,
			body.data,
			deps.random,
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
	const ctx: PhoneContext = deps;
	app.register(
		async (scoped) => {
			registerV1(scoped, ctx);
			registerV2(scoped, ctx);
		},
		{ prefix: PREFIX },
	);
	return app;
}
