import type { FastifyInstance } from "fastify";

/*
 * The door of the test drive's pages (no login): the address itself. Host must be exactly the
 * loopback address the page was built for, a write must come from the page's own origin, and
 * a read another site's page starts is refused.
 */

const HOST = /^127\.0\.0\.1:\d{1,5}$/;

export function guardLoopback(
	app: Pick<FastifyInstance, "addHook">,
	host: string,
	headers: Readonly<Record<string, string>>,
): void {
	if (!HOST.test(host))
		throw new Error("the test phone only serves a loopback address");
	const origin = `http://${host}`;
	app.addHook("onRequest", async (req, reply) => {
		for (const [name, value] of Object.entries(headers))
			reply.header(name, value);
		if (req.headers.host !== host)
			return reply.code(421).send({ code: "wrong_host" });
		const site = req.headers["sec-fetch-site"];
		// The page itself may be opened from a link: it carries no data and cannot be framed.
		const opened =
			req.method === "GET" &&
			req.url === "/" &&
			req.headers["sec-fetch-mode"] === "navigate" &&
			req.headers["sec-fetch-dest"] === "document";
		if (
			site !== undefined &&
			site !== "same-origin" &&
			site !== "none" &&
			!opened
		)
			return reply.code(403).send({ code: "refused" });
		if (req.method !== "GET" && req.headers.origin !== origin)
			return reply.code(403).send({ code: "refused" });
	});
}
