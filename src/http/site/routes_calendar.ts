import type { FastifyInstance } from "fastify";
import { readCalendarFeed } from "../../services/website/calendar_feed.js";
import type { SiteContext } from "./context.js";

/*
 * The calendar feed: the secret in the address is the whole proof, and only its hash is compared.
 * A link that is unknown, revoked or malformed is the same plain "not found".
 */
export function registerCalendarRoutes(
	app: FastifyInstance,
	ctx: SiteContext,
): void {
	app.get<{ Params: { token: string } }>(
		"/calendar/:token.ics",
		async (request, reply) => {
			const feed = await readCalendarFeed(ctx.services, request.params.token);
			if (feed === undefined) return reply.callNotFound();
			return reply
				.header("cache-control", "private, no-store")
				.header("content-disposition", 'attachment; filename="visits.ics"')
				.header("x-robots-tag", "noindex, nofollow")
				.type("text/calendar; charset=utf-8")
				.send(feed);
		},
	);
}
