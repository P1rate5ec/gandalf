import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { Logger } from "pino";
import type { ServiceDeps } from "../../services/deps.js";
import { listSiteProducts } from "../../services/website/products.js";
import { siteFacts } from "./facts.js";
import type { SafeHtml } from "./html.js";
import type { Shell } from "./layout.js";
import {
	areaPage,
	contactPage,
	homePage,
	messagePage,
	privacyPage,
	productsPage,
	servicesPage,
} from "./pages.js";
import { type Door, guardSite, siteHeaders } from "./security.js";
import { ICON_SVG, SITE_CSS } from "./styles.js";

/**
 * The public website (`pnpm site`): pages from the business configuration, the estimate form, the
 * chat, the booking page and the owner's calendar feed. A public root (CLAUDE.md invariant 1): it
 * reaches services and the brain's HTTP API and nothing of the owner's.
 */
export interface SiteAppDeps {
	readonly services: ServiceDeps;
	/** The address this process listens on: `127.0.0.1:<port>`. */
	readonly host: string;
	readonly logger?: Logger | undefined;
}

export const HTML_TYPE = "text/html; charset=utf-8";
const LOOPBACK = /^127\.0\.0\.1:\d{1,5}$/;

export function buildSiteApp(deps: SiteAppDeps): FastifyInstance {
	if (!LOOPBACK.test(deps.host))
		throw new Error("the website listens on a loopback address only");
	const { services } = deps;
	const { config } = services;
	const address = config.website.address;
	const https = address?.startsWith("https://") === true;
	const origins = new Set([`http://${deps.host}`]);
	if (address !== undefined) origins.add(address);
	const door: Door = {
		origins,
		hosts: new Set([...origins].map((o) => o.replace(/^https?:\/\//, ""))),
	};
	const facts = siteFacts(config);
	const app = Fastify({
		logger: false,
		trustProxy: false,
		exposeHeadRoutes: false,
		bodyLimit: 64 * 1024,
		routerOptions: { maxParamLength: 256 },
	});
	app.removeContentTypeParser("text/plain");
	guardSite(app, door, siteHeaders(https));

	const shell = async (): Promise<Shell> => ({
		facts,
		chat: false,
		products: (await listSiteProducts(services)).length > 0,
		indexable: https,
	});
	const send = (reply: FastifyReply, body: SafeHtml, status = 200) =>
		reply.code(status).type(HTML_TYPE).send(body.value);

	app.setNotFoundHandler(async (_request, reply) =>
		send(
			reply,
			messagePage(
				{ facts, chat: false, products: false, indexable: false },
				"Not found",
				"There is nothing at this address.",
			),
			404,
		),
	);
	app.setErrorHandler((error, request, reply) => {
		const status = (error as { statusCode?: number }).statusCode ?? 500;
		const code = status >= 400 && status < 500 ? status : 500;
		// The error class only: a query error can embed what a visitor wrote.
		if (code === 500)
			deps.logger?.error(
				{
					event: "site_request_failed",
					route: request.routeOptions.url,
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"site request failed",
			);
		return send(
			reply,
			messagePage(
				{ facts, chat: false, products: false, indexable: false },
				code === 500 ? "Something went wrong" : "That did not work",
				code === 500
					? "Your request was not received. Please try again in a moment."
					: "The page could not read what was sent. Please try again.",
			),
			code,
		);
	});

	const asset = (path: string, type: string, body: string): void => {
		app.get(path, async (_request, reply) =>
			reply
				.header("cache-control", "public, max-age=300")
				.type(type)
				.send(body),
		);
	};
	asset("/site.css", "text/css; charset=utf-8", SITE_CSS);
	asset("/icon.svg", "image/svg+xml", ICON_SVG);
	asset(
		"/robots.txt",
		"text/plain; charset=utf-8",
		https
			? "User-agent: *\nDisallow: /b/\nDisallow: /calendar/\nDisallow: /visit\n"
			: "User-agent: *\nDisallow: /\n",
	);
	app.get("/healthz", async () => ({ status: "ok" }));

	app.get("/", async (_request, reply) => send(reply, homePage(await shell())));
	const has = {
		services: facts.services.length > 0 || facts.topics.has("services"),
		area:
			facts.areas.length > 0 ||
			facts.hours.length > 0 ||
			facts.topics.has("service_area") ||
			facts.topics.has("hours"),
	};
	if (has.services)
		app.get("/services", async (_request, reply) =>
			send(reply, servicesPage(await shell())),
		);
	if (has.area)
		app.get("/area", async (_request, reply) =>
			send(reply, areaPage(await shell())),
		);
	app.get("/products", async (_request, reply) => {
		const products = await listSiteProducts(services);
		const s = { ...(await shell()), products: products.length > 0 };
		return products.length === 0
			? send(
					reply,
					messagePage(s, "Not found", "There is nothing at this address."),
					404,
				)
			: send(reply, productsPage(s, products, config));
	});
	app.get("/contact", async (_request, reply) =>
		send(reply, contactPage(await shell())),
	);
	app.get("/privacy", async (_request, reply) =>
		send(reply, privacyPage(await shell(), config)),
	);
	return app as unknown as FastifyInstance;
}
