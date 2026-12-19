import type { FastifyInstance } from "fastify";
import { ownerUsage } from "../../services/owner/usage.js";
import { type PhoneContext, send } from "./app.js";
import { iso } from "./shapes.js";

/*
 * The "usage" section of docs/mobile/api-contract.md (lane settler, D-184): this month's calls,
 * messages and the assistant's model use, and the call caps' headroom over the last 24 hours, for
 * More > Usage and the warning on Today. Read only; counted by src/services/owner/usage.ts.
 */

export function registerUsage(app: FastifyInstance, ctx: PhoneContext): void {
	const services = ctx.services;
	app.get("/usage", async (_req, reply) => {
		const got = await ownerUsage(services);
		if (!got.ok)
			return got.problem === "bad_timezone"
				? send(
						reply,
						409,
						"bad_timezone",
						"The business time zone is not valid, so the month can't be counted.",
					)
				: send(
						reply,
						409,
						"bad_limits",
						"A call limit in the settings is not a usable number. Fix it on the computer.",
					);
		const u = got.usage;
		return {
			month: {
				key: u.month.key,
				starts_at: iso(u.month.starts_at),
				ends_at: iso(u.month.ends_at),
			},
			timezone: u.timezone,
			calls: u.calls,
			messages_sent: u.messages_sent,
			model: u.model,
			caps: u.caps,
			warn_at_pct: u.warn_at_pct,
			warning: u.warning,
			as_of: iso(u.as_of),
		};
	});
}
