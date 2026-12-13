import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { PRODUCT_REQUEST_STATUSES } from "../../domain/shared/enums.js";
import type { ResaleResult } from "../../services/resale/common.js";
import { requestsWithStatus } from "../../services/resale/desk.js";
import { addPhoto, proposeItem } from "../../services/resale/intake.js";
import {
	cancelRequest,
	decideRequest,
} from "../../services/resale/requests.js";
import { stockRecord } from "../../services/resale/stock.js";
import { MAX_PHOTO_BYTES, type PhoneContext, send } from "./app.js";
import {
	clean,
	cleanOrNull,
	iso,
	isoOrNull,
	money,
	moneyOrNull,
} from "./shapes.js";

/*
 * v2, the stock desk: an item with its photos and history, stock intake from a photo taken on the
 * phone (multipart, the resale desk's own photo path: proposeItem then addPhoto, which checks the
 * bytes are a photo and stores them in the desk's folder), and the buyers' offers and holds,
 * decided by what the phone saw (quantity, unit price, currency).
 */

export const MULTIPART = /^multipart\/form-data;/i;

const seen = z.strictObject({
	quantity: z.number().int().min(1),
	unit_price_minor: z.number().int().min(0).nullable(),
	currency: z
		.string()
		.regex(/^[A-Z]{3}$/)
		.nullable(),
});
const decideBody = z.strictObject({
	answer: z.enum(["approve", "decline"]),
	hold_until: z.iso.datetime().optional(),
	seen,
});
const cancelBody = z.strictObject({ seen });
const STATUS_WORDS = [...PRODUCT_REQUEST_STATUSES, "open", "all"] as const;
const statusQuery = z.strictObject({ status: z.enum(STATUS_WORDS).optional() });

/** One file field `photo` and, for intake, the owner's words; undefined for anything else. */
async function formOf(
	req: FastifyRequest,
): Promise<{ words: string | null; bytes: Uint8Array } | undefined> {
	const type = req.headers["content-type"] ?? "";
	if (!MULTIPART.test(type) || !Buffer.isBuffer(req.body)) return undefined;
	try {
		const form = await new Response(new Uint8Array(req.body), {
			headers: { "content-type": type },
		}).formData();
		const photos = form.getAll("photo");
		const photo = photos[0];
		const words = form.get("words");
		if (
			photos.length !== 1 ||
			photo === undefined ||
			typeof photo === "string" ||
			photo.size === 0 ||
			photo.size > MAX_PHOTO_BYTES ||
			(words !== null && typeof words !== "string")
		)
			return undefined;
		return { words, bytes: new Uint8Array(await photo.arrayBuffer()) };
	} catch {
		return undefined;
	}
}

function resale<T>(
	reply: FastifyReply,
	result: ResaleResult<T>,
	ok: (value: T) => unknown,
) {
	if (result.ok) return ok(result.value);
	const { code, message } = result.error;
	if (code === "not_found" || code === "no_item" || code === "no_request")
		return send(reply, 404, "not_found", message);
	if (code === "changed") return send(reply, 409, "changed", message);
	if (code === "photos_off") return send(reply, 503, code, message);
	return send(reply, 422, code, message);
}

export function registerV2Stock(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;
	app.addContentTypeParser(
		MULTIPART,
		{ parseAs: "buffer", bodyLimit: MAX_PHOTO_BYTES + 64 * 1024 },
		(_req, body, done) => done(null, body),
	);

	app.get("/stock/requests", async (req, reply) => {
		const query = statusQuery.safeParse(req.query);
		if (!query.success)
			return send(
				reply,
				400,
				"bad_request",
				`status is one of ${STATUS_WORDS.join(", ")}.`,
			);
		const wanted = query.data.status ?? "pending_owner_approval";
		const statuses =
			wanted === "all"
				? PRODUCT_REQUEST_STATUSES
				: wanted === "open"
					? (["pending_owner_approval", "approved"] as const)
					: [wanted];
		return {
			requests: (await requestsWithStatus(services, statuses)).map((r) => ({
				id: r.product_request_id,
				status: r.status,
				product: clean(r.product),
				quantity: r.quantity,
				kind: r.kind,
				unit_price: moneyOrNull(r.unit_price_minor, r.currency),
				hold_ends: isoOrNull(r.hold_ends),
				at: iso(r.created_at),
				// The quantity and price are what a yes (or a cancel) covers; send them back as `seen`.
				needs_face_id: true,
			})),
		};
	});
	app.post<{ Params: { id: string } }>(
		"/stock/requests/:id",
		async (req, reply) => {
			const body = decideBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Say approve or decline, until when it is held, and what you saw.",
				);
			const done = await decideRequest(services, {
				product_request_id: req.params.id,
				approve: body.data.answer === "approve",
				hold_until:
					body.data.hold_until === undefined
						? null
						: new Date(body.data.hold_until),
				seen: body.data.seen,
			});
			return resale(reply, done, (v) => ({
				outcome: body.data.answer === "approve" ? "approved" : "declined",
				held: v.held,
			}));
		},
	);
	app.post<{ Params: { id: string } }>(
		"/stock/requests/:id/cancel",
		async (req, reply) => {
			const body = cancelBody.safeParse(req.body);
			if (!body.success)
				return send(reply, 400, "bad_request", "Send what you saw.");
			const done = await cancelRequest(services, {
				product_request_id: req.params.id,
				seen: body.data.seen,
			});
			return resale(reply, done, (v) => ({
				outcome: "cancelled",
				released: v.held,
			}));
		},
	);

	app.post("/stock/intake", async (req, reply) => {
		const form = await formOf(req);
		if (form === undefined)
			return send(
				reply,
				400,
				"bad_request",
				"Send one photo, and a few words of what it is.",
			);
		if (form.words !== null && clean(form.words) !== form.words)
			return send(reply, 422, "bad_words", "A card number is never kept.");
		const made = await proposeItem(services, { owner_words: form.words });
		if (!made.ok) return resale(reply, made, () => undefined);
		const photo = await addPhoto(services, {
			item_id: made.value.item_id,
			bytes: form.bytes,
		});
		return resale(reply, photo, (v) => ({
			item_id: made.value.item_id,
			photo_id: v.photo_id,
			state: "proposed",
			note: "A proposal only: it reaches the catalogue when you confirm its facts.",
		}));
	});
	app.post<{ Params: { id: string } }>(
		"/stock/:id/photos",
		async (req, reply) => {
			const form = await formOf(req);
			if (form === undefined || form.words !== null)
				return send(reply, 400, "bad_request", "Send one photo.");
			const photo = await addPhoto(services, {
				item_id: req.params.id,
				bytes: form.bytes,
			});
			return resale(reply, photo, (v) => ({
				item_id: req.params.id,
				photo_id: v.photo_id,
			}));
		},
	);

	app.get<{ Params: { id: string } }>("/stock/:id", async (req, reply) => {
		const record = await stockRecord(services, req.params.id);
		if (record === undefined)
			return send(reply, 404, "not_found", "There is no such item.");
		const { item, product, movements, photos } = record;
		return {
			id: item.id,
			title: clean(item.title ?? product?.name ?? "Untitled item"),
			state: item.state,
			category: cleanOrNull(item.category),
			condition: cleanOrNull(item.condition),
			measurements: cleanOrNull(item.measurements),
			location: cleanOrNull(item.location),
			owner_words: cleanOrNull(item.ownerWords),
			quantity: {
				on_hand: item.quantityOnHand,
				held: item.quantityHeld,
				sold: item.quantitySold,
				returned: item.quantityReturned,
			},
			asking: moneyOrNull(product?.listPriceCents, product?.currency),
			unit_cost:
				item.unitCostMinor === null || item.currency === null
					? null
					: money(item.unitCostMinor, item.currency),
			confirmed_at: isoOrNull(item.confirmedAt),
			photos: photos.map((p) => ({
				id: p.id,
				media_type: p.mediaType,
				at: iso(p.addedAt),
			})),
			movements: movements.map((m) => ({ kind: m.kind, at: iso(m.at) })),
		};
	});
}
