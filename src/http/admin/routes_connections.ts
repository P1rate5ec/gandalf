import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { CATALOG, isConnectionName } from "../../domain/connections/index.js";
import { disconnectConnection } from "../../services/connections/disconnect.js";
import {
	decideDraft,
	waitingDrafts,
} from "../../services/connections/drafts.js";
import type { ConnectionsKit } from "../../services/connections/kit.js";
import {
	setUses,
	switchConnection,
} from "../../services/connections/records.js";
import { syncConnection } from "../../services/connections/sync.js";
import {
	connectionViews,
	quickBooksInvoices,
} from "../../services/connections/views.js";
import type { PageContext } from "./pages.js";
import { renderMessage } from "./pages.js";
import { connectionsPage } from "./view_connections.js";

/*
 * The Connections page and its actions (D-157), behind the inspection login; every write is a
 * same-origin POST ending in a redirect, a refusal is a page with fixed words. Connecting is done in
 * the terminal, never here.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const BACK = "/connections";

export function registerConnectionRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	kit: ConnectionsKit | undefined,
): void {
	const { services } = ctx;
	const message = (
		reply: FastifyReply,
		status: number,
		title: string,
		text: string,
	) =>
		reply
			.code(status)
			.type(HTML_TYPE)
			.send(renderMessage(ctx, title, text).value);
	const nameOf = (raw: string) => (isConnectionName(raw) ? raw : undefined);

	app.get(BACK, async (_req, reply) => {
		const [views, drafts, invoices] = await Promise.all([
			connectionViews(services),
			waitingDrafts(services),
			quickBooksInvoices(services),
		]);
		return reply.type(HTML_TYPE).send(
			connectionsPage({
				views,
				drafts,
				invoices: invoices.invoices,
				reachable: kit !== undefined,
				fmt: ctx.fmt,
			}).value,
		);
	});

	app.post<{ Params: { name: string } }>(
		"/connections/:name/switch",
		async (req, reply) => {
			const name = nameOf(req.params.name);
			if (name === undefined)
				return message(reply, 404, "Not found", "There is no such connection.");
			const body = z
				.strictObject({ on: z.enum(["on", "off"]) })
				.safeParse(req.body);
			if (!body.success)
				return message(reply, 422, "Refused", "Say on or off.");
			const done = await switchConnection(
				services,
				name,
				body.data.on === "on",
			);
			if (!done.ok)
				return message(
					reply,
					409,
					"Refused",
					{
						not_connected: `${CATALOG[name].title} is not connected. Run: ${CATALOG[name].command}`,
						needs_reconnect: `${CATALOG[name].title} needs connecting again. Run: ${CATALOG[name].command}`,
						no_uses: "Tick at least one use first.",
					}[done.code],
				);
			return reply.redirect(BACK, 303);
		},
	);

	app.post<{ Params: { name: string } }>(
		"/connections/:name/uses",
		async (req, reply) => {
			const name = nameOf(req.params.name);
			if (name === undefined)
				return message(reply, 404, "Not found", "There is no such connection.");
			const fields = (req.body ?? {}) as Record<string, unknown>;
			const known = CATALOG[name].uses.map((u) => u.key);
			const extra = Object.keys(fields).find(
				(k) => !known.some((u) => k === `use_${u}`),
			);
			if (extra !== undefined || Object.values(fields).some((v) => v !== "on"))
				return message(reply, 422, "Refused", "The form was not understood.");
			const done = await setUses(
				services,
				name,
				known.filter((u) => fields[`use_${u}`] === "on"),
			);
			if (!done.ok)
				return message(
					reply,
					done.code === "not_connected" ? 409 : 422,
					"Refused",
					done.code === "not_connected"
						? "It is not connected."
						: `That use was not allowed when you connected. Run: ${CATALOG[name].command}`,
				);
			return reply.redirect(BACK, 303);
		},
	);

	app.post<{ Params: { name: string } }>(
		"/connections/:name/sync",
		async (req, reply) => {
			const name = nameOf(req.params.name);
			if (name === undefined)
				return message(reply, 404, "Not found", "There is no such connection.");
			if (kit === undefined)
				return message(
					reply,
					503,
					"Not here",
					"This page cannot reach the providers. Run: pnpm connect sync",
				);
			await syncConnection(services, kit, name);
			return reply.redirect(BACK, 303);
		},
	);

	app.post<{ Params: { name: string } }>(
		"/connections/:name/disconnect",
		async (req, reply) => {
			const name = nameOf(req.params.name);
			if (name === undefined)
				return message(reply, 404, "Not found", "There is no such connection.");
			const done = await disconnectConnection(services, kit, name);
			// V-3 (D-168): another program holds the sign-in; nothing changed. Try again later.
			if (!done.ok && done.code === "busy") {
				reply.header("retry-after", "60");
				return message(reply, 409, "Busy, try again", done.message);
			}
			if (!done.ok)
				return done.code === "not_connected"
					? message(reply, 409, "Refused", "It is not connected.")
					: message(
							reply,
							503,
							"Not here",
							`This page cannot reach the providers. Run: pnpm connect disconnect ${name}`,
						);
			return message(reply, 200, "Disconnected", done.note);
		},
	);

	app.post<{ Params: { id: string } }>(
		"/connections/drafts/:id",
		async (req, reply) => {
			const id = z.uuid().safeParse(req.params.id);
			const body = z
				.strictObject({
					answer: z.enum(["approve", "decline"]),
					shown_sha256: z.string().regex(/^[0-9a-f]{64}$/),
				})
				.safeParse(req.body);
			if (!id.success)
				return message(reply, 404, "Not found", "There is no such draft.");
			if (!body.success)
				return message(reply, 422, "Refused", "The form was not understood.");
			const done = await decideDraft(services, kit, {
				id: id.data,
				...body.data,
			});
			switch (done.outcome) {
				case "approved":
					return message(reply, 200, "Done", done.note);
				case "declined":
					return reply.redirect(BACK, 303);
				case "changed":
					return message(
						reply,
						409,
						"Changed",
						"What you saw is not what is there now. Nothing was done. Go back and look again.",
					);
				case "expired":
					return message(
						reply,
						409,
						"Too late",
						"It waited too long and was put away.",
					);
				case "not_found":
					return message(reply, 404, "Not found", "There is no such draft.");
				case "already_answered":
					return message(
						reply,
						409,
						"Already answered",
						"This was already answered.",
					);
				default:
					return message(
						reply,
						done.outcome === "failed" ? 502 : 409,
						"Not done",
						done.note,
					);
			}
		},
	);
}
