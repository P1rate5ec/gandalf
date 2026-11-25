import type { FastifyReply } from "fastify";
import type { Logger } from "pino";
import type { PhotoStore } from "../../adapters/lead_photos/port.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { SiteFacts } from "./facts.js";
import type { SafeHtml } from "./html.js";
import type { Shell } from "./layout.js";
import type { SiteLimiter } from "./limits.js";
import type { Visitors } from "./visitor.js";

/** What the site's routes share. */
export interface SiteContext {
	readonly services: ServiceDeps;
	readonly photos: PhotoStore;
	readonly lexicon: EmergencyLexicon;
	readonly facts: SiteFacts;
	readonly visitors: Visitors;
	readonly limiter: SiteLimiter;
	readonly logger: Logger | undefined;
	shell(): Promise<Shell>;
}

export const HTML_TYPE = "text/html; charset=utf-8";

export function send(
	reply: FastifyReply,
	body: SafeHtml,
	status = 200,
): FastifyReply {
	return reply.code(status).type(HTML_TYPE).send(body.value);
}
