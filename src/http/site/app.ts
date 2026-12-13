import Fastify, { type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import type { PhotoStore } from "../../adapters/lead_photos/port.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import type { ServiceDeps } from "../../services/deps.js";
import { listSiteProducts } from "../../services/website/products.js";
import { CHAT_JS } from "./chat_script.js";
import { type SiteContext, send } from "./context.js";
import { siteFacts } from "./facts.js";
import type { Shell } from "./layout.js";
import { SiteLimiter, siteLimits } from "./limits.js";
import {
	areaPage,
	contactPage,
	homePage,
	messagePage,
	privacyPage,
	productsPage,
	servicesPage,
} from "./pages.js";
import { registerBookingRoutes } from "./routes_booking.js";
import { registerCalendarRoutes } from "./routes_calendar.js";
import { type ChatDeps, registerChatRoutes } from "./routes_chat.js";
import { registerEstimateRoutes } from "./routes_estimate.js";
import { registerEstimateLinkRoutes } from "./routes_estimate_link.js";
import { registerVisitRoutes } from "./routes_visit.js";
import { type Door, guardSite, siteHeaders } from "./security.js";
import { ICON_SVG, SITE_CSS } from "./styles.js";
import { Visitors } from "./visitor.js";

/**
 * The public website (`pnpm site`): pages from the business configuration, the estimate form, the
 * chat, the booking page and the owner's calendar feed. A public root (CLAUDE.md invariant 1): it
 * reaches services and the brain's HTTP API and nothing of the owner's.
 */
export interface SiteAppDeps {
	readonly services: ServiceDeps;
	/** The address this process listens on: `127.0.0.1:<port>`. */
	readonly host: string;
	readonly photos: PhotoStore;
	readonly lexicon: EmergencyLexicon;
	/** Unset: there is no chat, and no page speaks of one. */
	readonly chat?: ChatDeps | undefined;
	/** Behind a reverse proxy on this machine: the visitor's address is the one it forwards. */
	readonly behind_proxy?: boolean | undefined;
	readonly logger?: Logger | undefined;
}

export const REQUEST_TIMEOUT_MS = 120_000;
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
		trustProxy: deps.behind_proxy === true ? "127.0.0.1" : false,
		exposeHeadRoutes: true,
		bodyLimit: 64 * 1024,
		// A whole request arrives in this time or its connection ends: a slow one holds no place.
		requestTimeout: REQUEST_TIMEOUT_MS,
		routerOptions: { maxParamLength: 256 },
	});
	app.removeContentTypeParser("text/plain");
	guardSite(app, door, siteHeaders(https));

	const shell = async (): Promise<Shell> => ({
		facts,
		chat: deps.chat !== undefined,
		products: (await listSiteProducts(services)).length > 0,
		indexable: https,
	});
	const ctx: SiteContext = {
		services,
		photos: deps.photos,
		lexicon: deps.lexicon,
		facts,
		visitors: new Visitors(services.clock, https),
		limiter: new SiteLimiter(services.clock, siteLimits(config.website.limits)),
		logger: deps.logger,
		shell,
	};
	app.addContentTypeParser(
		"application/x-www-form-urlencoded",
		{ parseAs: "string" },
		(_request, body, done) => done(null, body),
	);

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
					: code === 413
						? "The photos are too large together. Go back, choose fewer, and send it again; what you typed is still there."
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
			? "User-agent: *\nDisallow: /b/\nDisallow: /e/\nDisallow: /calendar/\nDisallow: /visit\n"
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
	if (deps.chat !== undefined) {
		asset("/chat.js", "text/javascript; charset=utf-8", CHAT_JS);
		registerChatRoutes(app as unknown as FastifyInstance, ctx, deps.chat);
	}
	const routes = app as unknown as FastifyInstance;
	registerEstimateRoutes(routes, ctx);
	registerEstimateLinkRoutes(routes, ctx);
	registerBookingRoutes(routes, ctx);
	registerVisitRoutes(routes, ctx);
	registerCalendarRoutes(routes, ctx);
	return app as unknown as FastifyInstance;
}
