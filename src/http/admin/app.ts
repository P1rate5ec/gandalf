import Fastify, { type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { z } from "zod";
import type { PhotoStore } from "../../adapters/lead_photos/port.js";
import type { PhotoStore as JobPhotoStore } from "../../adapters/photos/port.js";
import { ComputerDesk } from "../../services/computer_use/desk.js";
import type { ConnectionsKit } from "../../services/connections/kit.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { MessagePort } from "../../services/office/approvals_types.js";
import type { OnboardPort } from "../../services/onboarding/port.js";
import { checkDatabase } from "../../services/readiness.js";
import type { ResaleDeps } from "../../services/resale/common.js";
import type { StylePort } from "../../services/style_port.js";
import { readLeadPhoto } from "../../services/website/photos.js";
import { AdminAuth } from "./auth.js";
import { createFormatter } from "./format.js";
import type { SafeHtml } from "./html.js";
import { type AdminLogin, adminLoginSchema } from "./login_store.js";
import { fromOwnOrigin, READ_METHODS } from "./own_origin.js";
import {
	type PageContext,
	renderAppointments,
	renderCall,
	renderCalls,
	renderContact,
	renderContacts,
	renderLeads,
	renderMore,
	renderOffers,
	renderOverview,
	renderProducts,
	renderSettings,
	renderTasks,
} from "./pages.js";
import { registerApprovalRoutes } from "./routes_approvals.js";
import { registerConnectionRoutes } from "./routes_connections.js";
import { registerFollowUpRoutes } from "./routes_follow_ups.js";
import { registerLiveRoutes } from "./routes_live.js";
import { registerOfficeRoutes } from "./routes_office.js";
import { registerOwnerDayRoutes } from "./routes_owner_day.js";
import { registerPhotoRoutes } from "./routes_photos.js";
import { registerResaleRoutes } from "./routes_resale.js";
import { registerReviewRoutes } from "./routes_reviews.js";
import { registerRoutineRoutes } from "./routes_routines.js";
import { registerSetupRoutes } from "./routes_setup.js";
import { registerStyleRoutes } from "./routes_style.js";
import { messagePage } from "./view_call.js";
import { type DeskView, deskPage } from "./view_desk.js";

export interface AdminAppDeps {
	readonly services: ServiceDeps;
	readonly login: AdminLogin;
	readonly logger?: Logger;
	readonly desk?: ComputerDesk;
	/** The resale desk's photo folder and, when it is on, who describes a photo. */
	readonly resale?: Pick<ResaleDeps, "photos" | "describer">;
	/** The owner's own server on this computer (OWNER_PORT). */
	readonly owner_port?: number;
	/** Photos sent with requests; without it no photo is served. */
	readonly photos?: PhotoStore;
	/** Where job photos are kept; without one the photo pages hold none. */
	readonly job_photos?: JobPhotoStore;
	/** The owner's own service of the messages that wait; without it none is listed or answered. */
	readonly messages?: MessagePort;
	/** The owner's writing style (D-155); without it the style page says it is not here. */
	readonly style?: StylePort;
	/** The owner's connections (D-157); without it they are shown and switched, never read or revoked. */
	readonly connections?: ConnectionsKit;
	/** Setup (D-164): the checklist, the website reading and each fact's Accept; without it Setup says it is not here. */
	readonly onboard?: OnboardPort;
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"content-security-policy":
		"default-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
	"permissions-policy": "camera=(), microphone=(), geolocation=()",
	"cross-origin-resource-policy": "same-origin",
	"x-content-type-options": "nosniff",
	// Not no-referrer: with it a browser sends "Origin: null" with these pages' own forms.
	"referrer-policy": "same-origin",
	"cache-control": "no-store",
	"x-frame-options": "DENY",
};

const DEFAULT_OWNER_PORT = 4320;
const HTML_TYPE = "text/html; charset=utf-8";
const callsQuery = z.object({ before: z.iso.datetime().optional() });

/**
 * Inspection UI (R-20). Every route, including unknown paths, sits behind HTTP
 * Basic authentication. The desk, the approvals, the follow-up, the resale, the office and the unanswered pages
 * are the only ones with POST handlers; every other is a GET. Whatever is not a read needs this
 * server's own Origin, decided here once, after the login and before a body is read (FL-74).
 * /healthz is also behind authentication (nothing is public); it answers liveness only.
 */
export function buildAdminApp(deps: AdminAppDeps): FastifyInstance {
	const parsed = adminLoginSchema.safeParse(deps.login);
	if (!parsed.success) {
		throw new Error(
			"No valid inspection login was provided: refusing to build the inspection UI",
		);
	}
	const { services } = deps;
	const fmt = createFormatter(services.config, services.clock);
	const auth = new AdminAuth(parsed.data, services.clock);
	const desk =
		deps.desk ?? new ComputerDesk(() => services.clock.now().getTime());
	const app = Fastify({
		exposeHeadRoutes: false,
		// Longer than Fastify's default 100, so an over-long id reaches a route's own
		// check and is a plain 404, never a 414 from the router.
		routerOptions: { maxParamLength: 512 },
		...(deps.logger === undefined
			? { logger: false }
			: { loggerInstance: deps.logger }),
	});

	app.addContentTypeParser(
		"application/x-www-form-urlencoded",
		{ parseAs: "string" },
		(_request, body, done) => {
			const params = new URLSearchParams(String(body));
			const fields: Record<string, string> = {};
			for (const [key, value] of params) fields[key] = value;
			done(null, fields);
		},
	);

	app.addHook("onRequest", async (request, reply) => {
		for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
			reply.header(name, value);
		}
		const decision = await auth.check(
			request.ip,
			request.headers.authorization,
		);
		if (decision === "allowed") {
			if (READ_METHODS.has(request.method) || fromOwnOrigin(request.headers))
				return;
			return reply
				.code(403)
				.type(HTML_TYPE)
				.send(
					messagePage(
						fmt,
						"Refused",
						"This can only be sent from these pages. Go back and try again.",
					).value,
				);
		}
		if (decision === "rate_limited") {
			return reply.code(429).header("retry-after", "300").send("");
		}
		return reply
			.code(401)
			.header("www-authenticate", 'Basic realm="inspection"')
			.send("");
	});

	app.setNotFoundHandler((_request, reply) =>
		reply
			.code(404)
			.type(HTML_TYPE)
			.send(
				messagePage(fmt, "Not found", "There is nothing at this address.")
					.value,
			),
	);
	app.setErrorHandler((error, request, reply) => {
		// L-3: the error class and code only; a query error can embed SQL and parameters.
		const code = (error as { code?: unknown } | null)?.code;
		request.log.error(
			{
				event: "inspection_request_failed",
				error_class:
					error instanceof Error ? error.constructor.name : typeof error,
				...(typeof code === "string" ? { error_code: code.slice(0, 64) } : {}),
			},
			"inspection request failed",
		);
		return reply
			.code(500)
			.type(HTML_TYPE)
			.send(messagePage(fmt, "Error", "Something went wrong.").value);
	});

	const send = (
		reply: { type(t: string): { send(b: string): unknown } },
		body: SafeHtml,
	) => reply.type(HTML_TYPE).send(body.value);

	// Which data feeds which page lives in pages.ts (shared with the static preview).
	const ctx: PageContext = { services, fmt };
	app.get("/", async (_request, reply) =>
		send(reply, await renderOverview(ctx, await deps.onboard?.setup())),
	);
	app.get("/calls", async (request, reply) => {
		const query = callsQuery.safeParse(request.query);
		if (!query.success) {
			return reply
				.code(400)
				.type(HTML_TYPE)
				.send(
					messagePage(fmt, "Bad request", "The paging value is not valid.")
						.value,
				);
		}
		return send(
			reply,
			await renderCalls(
				ctx,
				query.data.before === undefined
					? undefined
					: new Date(query.data.before),
			),
		);
	});
	app.get<{ Params: { id: string } }>("/calls/:id", async (request, reply) => {
		const body = await renderCall(ctx, request.params.id);
		if (body === undefined) {
			return reply
				.code(404)
				.type(HTML_TYPE)
				.send(messagePage(fmt, "Not found", "No such call.").value);
		}
		return send(reply, body);
	});
	const { photos } = deps;
	if (photos !== undefined)
		app.get<{ Params: { id: string } }>(
			"/photos/:id",
			async (request, reply) => {
				const photo = await readLeadPhoto(services, photos, request.params.id);
				if (photo === null)
					return reply
						.code(404)
						.type(HTML_TYPE)
						.send(messagePage(fmt, "Not found", "No such photo.").value);
				// A picture on its own: its policy allows that one picture and nothing else.
				return reply
					.header(
						"content-security-policy",
						"default-src 'none'; img-src 'self'; sandbox",
					)
					.header("content-disposition", "inline")
					.type(photo.media_type)
					.send(photo.data);
			},
		);
	app.get("/contacts", async (_request, reply) =>
		send(reply, await renderContacts(ctx)),
	);
	app.get<{ Params: { id: string } }>(
		"/contacts/:id",
		async (request, reply) => {
			const body = await renderContact(ctx, request.params.id);
			if (body === undefined) {
				return reply
					.code(404)
					.type(HTML_TYPE)
					.send(messagePage(fmt, "Not found", "No such contact.").value);
			}
			return send(reply, body);
		},
	);
	app.get("/leads", async (_request, reply) =>
		send(reply, await renderLeads(ctx)),
	);
	app.get("/appointments", async (_request, reply) =>
		send(reply, await renderAppointments(ctx)),
	);
	app.get("/tasks", async (_request, reply) =>
		send(reply, await renderTasks(ctx)),
	);
	app.get("/products", async (_request, reply) =>
		send(reply, await renderProducts(ctx)),
	);
	app.get("/offers", async (_request, reply) =>
		send(reply, await renderOffers(ctx)),
	);
	app.get("/more", (_request, reply) => send(reply, renderMore(ctx)));
	app.get("/settings", (_request, reply) => send(reply, renderSettings(ctx)));
	registerApprovalRoutes(app as unknown as FastifyInstance, ctx, deps.messages);
	registerFollowUpRoutes(app as unknown as FastifyInstance, ctx);
	registerStyleRoutes(app as unknown as FastifyInstance, ctx, deps.style);
	registerConnectionRoutes(
		app as unknown as FastifyInstance,
		ctx,
		deps.connections,
	);
	registerResaleRoutes(
		app as unknown as FastifyInstance,
		{ services: { ...services, ...(deps.resale ?? {}) }, fmt },
		SECURITY_HEADERS["content-security-policy"] ?? "default-src 'none'",
	);
	registerOwnerDayRoutes(
		app as unknown as FastifyInstance,
		ctx,
		deps.owner_port ?? DEFAULT_OWNER_PORT,
	);
	registerOfficeRoutes(app as unknown as FastifyInstance, ctx);
	registerRoutineRoutes(app as unknown as FastifyInstance, ctx);
	registerLiveRoutes(app as unknown as FastifyInstance, ctx);
	registerReviewRoutes(
		app as unknown as FastifyInstance,
		ctx,
		deps.connections,
	);
	registerPhotoRoutes(app as unknown as FastifyInstance, ctx, deps.job_photos);
	registerSetupRoutes(app as unknown as FastifyInstance, ctx, deps.onboard);
	const deskView = (): DeskView => desk.view();
	app.get("/desk", async (_request, reply) =>
		send(reply, deskPage(deskView(), fmt)),
	);
	app.post("/desk/kill", async (_request, reply) => {
		desk.kill();
		return reply.redirect("/desk", 303);
	});
	app.post<{ Params: { id: string } }>(
		"/desk/approvals/:id",
		async (request, reply) => {
			const decision = (request.body as { decision?: string } | undefined)
				?.decision;
			if (decision === "approve") desk.approve(request.params.id);
			else desk.deny(request.params.id);
			return reply.redirect("/desk", 303);
		},
	);
	app.get("/healthz", async (_request, reply) =>
		reply.type("application/json; charset=utf-8").send({ status: "ok" }),
	);
	app.get("/readyz", async (_request, reply) => {
		const result = await checkDatabase(services.db);
		return reply
			.code(result.ok ? 200 : 503)
			.type("application/json; charset=utf-8")
			.send(
				result.ok
					? { status: "ready" }
					: { status: "unavailable", code: result.code },
			);
	});
	// With a pino instance Fastify's logger type narrows to pino's Logger; callers only need the base surface.
	return app as unknown as FastifyInstance;
}
