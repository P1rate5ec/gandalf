import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MAX_PHOTO_BYTES } from "../../domain/resale/images.js";
import { addPhoto, photoBytes } from "../../services/resale/intake.js";
import { renderMessage } from "./pages.js";
import {
	type ResalePageContext,
	renderBuying,
	renderInquiries,
	renderInquiry,
	renderResaleDesk,
	renderSales,
	renderStock,
	renderStockItem,
} from "./pages_resale.js";
import { RESALE_ACTIONS } from "./resale_actions.js";

/*
 * The resale pages and the owner's actions on them, behind the inspection login. Every write
 * is a same-origin POST that ends in a redirect; a refusal is a page with fixed words. A photo
 * is served as the bytes whose type was read from them, and nothing in it can run.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const MULTIPART = /^multipart\/form-data;/i;

type App = Pick<FastifyInstance, "get" | "post" | "addContentTypeParser">;

export function registerResaleRoutes(
	app: App,
	ctx: ResalePageContext,
	sameOriginWrite: (header: string | string[] | undefined) => boolean,
	/** The site's policy, to which the item page adds its own photos. */
	policy: string,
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
	const missing = (reply: FastifyReply) =>
		message(reply, 404, "Not found", "There is nothing at this address.");
	const crossSite = (request: FastifyRequest) =>
		!sameOriginWrite(request.headers["sec-fetch-site"]);
	const refused = (
		reply: FastifyReply,
		error: { code: string; message: string },
	) =>
		message(
			reply,
			error.code === "not_found" ? 404 : 422,
			"Refused",
			error.message,
		);

	app.addContentTypeParser(
		MULTIPART,
		{ parseAs: "buffer", bodyLimit: MAX_PHOTO_BYTES + 64 * 1024 },
		(_request, body, done) => done(null, body),
	);

	app.get<{ Querystring: { currency?: string } }>(
		"/resale",
		async (request, reply) => {
			const { currency } = request.query;
			return reply
				.type(HTML_TYPE)
				.send(
					(
						await renderResaleDesk(
							ctx,
							typeof currency === "string" && /^[A-Z]{3}$/.test(currency)
								? currency
								: null,
						)
					).value,
				);
		},
	);
	app.get("/resale/stock", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderStock(ctx)).value),
	);
	app.get<{ Params: { id: string } }>(
		"/resale/stock/:id",
		async (request, reply) => {
			const body = await renderStockItem(ctx, request.params.id);
			return body === undefined
				? missing(reply)
				: reply
						.header("content-security-policy", `${policy}; img-src 'self'`)
						.type(HTML_TYPE)
						.send(body.value);
		},
	);
	app.get<{ Params: { id: string } }>(
		"/resale/photos/:id",
		async (request, reply) => {
			const photo = await photoBytes(services, request.params.id);
			return photo === undefined
				? missing(reply)
				: reply
						.header(
							"content-security-policy",
							"default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'",
						)
						.header("content-disposition", "inline")
						.type(photo.media_type)
						.send(Buffer.from(photo.bytes));
		},
	);
	app.get("/resale/inquiries", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderInquiries(ctx)).value),
	);
	app.get<{ Params: { id: string } }>(
		"/resale/inquiries/:id",
		async (request, reply) => {
			const body = await renderInquiry(ctx, request.params.id);
			return body === undefined
				? missing(reply)
				: reply.type(HTML_TYPE).send(body.value);
		},
	);
	app.get("/resale/buying", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderBuying(ctx)).value),
	);
	app.get("/resale/sales", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderSales(ctx)).value),
	);

	app.post("/resale/photo", async (request, reply) => {
		if (crossSite(request)) return reply.code(403).send("");
		const fields = await uploadOf(request);
		if (fields === undefined)
			return message(reply, 422, "Refused", "Choose one photo to add.");
		const result = await addPhoto(services, fields);
		return result.ok
			? reply.redirect(
					`/resale/stock/${encodeURIComponent(fields.item_id)}`,
					303,
				)
			: refused(reply, result.error);
	});
	app.post<{ Params: { action: string } }>(
		"/resale/:action",
		async (request, reply) => {
			if (crossSite(request)) return reply.code(403).send("");
			const action = RESALE_ACTIONS.get(request.params.action);
			if (action === undefined) return missing(reply);
			const done = await action.run(services, request.body);
			if (done === undefined)
				return message(
					reply,
					422,
					"Refused",
					"A field is missing or is not in the form it needs.",
				);
			return done.answer.ok
				? reply.redirect(done.back, 303)
				: refused(reply, done.answer.error);
		},
	);
}

/** The item and one file of a multipart form; undefined for anything else. */
async function uploadOf(
	request: FastifyRequest,
): Promise<{ item_id: string; bytes: Uint8Array } | undefined> {
	const type = request.headers["content-type"] ?? "";
	if (!MULTIPART.test(type) || !Buffer.isBuffer(request.body)) return undefined;
	try {
		const form = await new Response(new Uint8Array(request.body), {
			headers: { "content-type": type },
		}).formData();
		const item_id = form.get("item_id");
		const photos = form.getAll("photo");
		const photo = photos[0];
		if (
			typeof item_id !== "string" ||
			photos.length !== 1 ||
			photo === undefined ||
			typeof photo === "string" ||
			photo.size === 0 ||
			photo.size > MAX_PHOTO_BYTES
		)
			return undefined;
		return { item_id, bytes: new Uint8Array(await photo.arrayBuffer()) };
	} catch {
		return undefined;
	}
}
