import Fastify, { type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { z } from "zod";
import { isUuid, type ServiceDeps } from "../../services/deps.js";
import {
	getCallView,
	getContactView,
	getOverview,
	listAppointmentRows,
	listCallRows,
	listContactRows,
	listLeadRows,
	listOffers,
	listProductRows,
	listTaskRows,
} from "../../services/inspection.js";
import { checkDatabase } from "../../services/readiness.js";
import { AdminAuth } from "./auth.js";
import { createFormatter } from "./format.js";
import type { SafeHtml } from "./html.js";
import { type AdminLogin, adminLoginSchema } from "./login_store.js";
import { callPage, messagePage } from "./view_call.js";
import { contactPage, contactsPage } from "./view_contacts.js";
import {
	appointmentsPage,
	callsPage,
	leadsPage,
	offersPage,
	overviewPage,
	productsPage,
	tasksPage,
} from "./views.js";

export interface AdminAppDeps {
	readonly services: ServiceDeps;
	readonly login: AdminLogin;
	readonly logger?: Logger;
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"content-security-policy":
		"default-src 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
	"x-frame-options": "DENY",
};

const HTML_TYPE = "text/html; charset=utf-8";
const callsQuery = z.object({ before: z.iso.datetime().optional() });
const CALLS_PAGE_SIZE = 50;

/**
 * Read-only inspection UI (R-20). Every route, including unknown paths, sits
 * behind HTTP Basic authentication. Only GET handlers exist. /healthz is also
 * behind authentication (nothing is public); it answers liveness only.
 */
export function buildAdminApp(deps: AdminAppDeps): FastifyInstance {
	const parsed = adminLoginSchema.safeParse(deps.login);
	if (!parsed.success) {
		throw new Error(
			"No valid inspection login was provided: refusing to build the inspection UI",
		);
	}
	const { services } = deps;
	const fmt = createFormatter(services.config);
	const auth = new AdminAuth(parsed.data, services.clock);
	const app = Fastify({
		exposeHeadRoutes: false,
		...(deps.logger === undefined
			? { logger: false }
			: { loggerInstance: deps.logger }),
	});

	app.addHook("onRequest", async (request, reply) => {
		for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
			reply.header(name, value);
		}
		const decision = await auth.check(
			request.ip,
			request.headers.authorization,
		);
		if (decision === "allowed") return;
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

	app.get("/", async (_request, reply) =>
		send(reply, overviewPage(await getOverview(services), fmt)),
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
		const page = await listCallRows(services, {
			limit: CALLS_PAGE_SIZE,
			...(query.data.before === undefined
				? {}
				: { before: new Date(query.data.before) }),
		});
		return send(reply, callsPage(page, fmt));
	});
	app.get<{ Params: { id: string } }>("/calls/:id", async (request, reply) => {
		const found = isUuid(request.params.id)
			? await getCallView(services, request.params.id)
			: undefined;
		if (found === undefined || !found.ok) {
			return reply
				.code(404)
				.type(HTML_TYPE)
				.send(messagePage(fmt, "Not found", "No such call.").value);
		}
		return send(reply, callPage(found.value, fmt));
	});
	app.get("/contacts", async (_request, reply) =>
		send(reply, contactsPage(await listContactRows(services), fmt)),
	);
	app.get<{ Params: { id: string } }>(
		"/contacts/:id",
		async (request, reply) => {
			const found = isUuid(request.params.id)
				? await getContactView(services, request.params.id)
				: undefined;
			if (found === undefined || !found.ok) {
				return reply
					.code(404)
					.type(HTML_TYPE)
					.send(messagePage(fmt, "Not found", "No such contact.").value);
			}
			return send(reply, contactPage(found.value, fmt));
		},
	);
	app.get("/leads", async (_request, reply) =>
		send(reply, leadsPage(await listLeadRows(services), fmt)),
	);
	app.get("/appointments", async (_request, reply) =>
		send(reply, appointmentsPage(await listAppointmentRows(services), fmt)),
	);
	app.get("/tasks", async (_request, reply) =>
		send(reply, tasksPage(await listTaskRows(services), fmt)),
	);
	app.get("/products", async (_request, reply) =>
		send(reply, productsPage(await listProductRows(services), fmt)),
	);
	app.get("/offers", async (_request, reply) =>
		send(reply, offersPage(await listOffers(services), fmt)),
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
