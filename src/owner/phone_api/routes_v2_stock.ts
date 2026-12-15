import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { cleanImage } from "../../domain/images/index.js";
import { PRODUCT_REQUEST_STATUSES } from "../../domain/shared/enums.js";
import type { ResaleResult } from "../../services/resale/common.js";
import { requestsWithStatus } from "../../services/resale/desk.js";
import {
	addPhoto,
	photoBytes,
	proposeItem,
} from "../../services/resale/intake.js";
import {
	cancelRequest,
	decideRequest,
} from "../../services/resale/requests.js";
import { stockRecord } from "../../services/resale/stock.js";
import { MAX_PHOTO_BYTES, type PhoneContext, send } from "./app.js";
import { noteWritten } from "./routes_field.js";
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

/**
 * One file field `photo`, cleaned (cleanPhoto), and the named text fields; undefined for anything
 * else (another field, two photos, an empty or too large file). `photo` is undefined when the bytes
 * are not a photo that can be cleaned.
 */
export async function formOf<F extends string>(
	req: FastifyRequest,
	fields: readonly F[],
): Promise<
	| {
			fields: Partial<Record<F, string>>;
			photo: { media_type: string; bytes: Uint8Array } | undefined;
	  }
	| undefined
> {
	const type = req.headers["content-type"] ?? "";
	if (!MULTIPART.test(type) || !Buffer.isBuffer(req.body)) return undefined;
	try {
		const form = await new Response(new Uint8Array(req.body), {
			headers: { "content-type": type },
		}).formData();
		const photos = form.getAll("photo");
		const photo = photos[0];
		if (
			photos.length !== 1 ||
			photo === undefined ||
			typeof photo === "string" ||
			photo.size === 0 ||
			photo.size > MAX_PHOTO_BYTES
		)
			return undefined;
		const out: Partial<Record<F, string>> = {};
		for (const [name, value] of form.entries()) {
			if (name === "photo") continue;
			if (!(fields as readonly string[]).includes(name)) return undefined;
			if (typeof value !== "string" || form.getAll(name).length !== 1)
				return undefined;
			out[name as F] = value;
		}
		return {
			fields: out,
			photo: cleanPhoto(new Uint8Array(await photo.arrayBuffer())),
		};
	} catch {
		return undefined;
	}
}

/**
 * A photo as it may be kept or shown: only the parts that hold the picture (src/domain/images),
 * so EXIF with its place and time, XMP, comments and thumbnails are dropped. undefined: not a
 * JPEG, PNG or WebP that can be read through, and so neither kept nor served.
 */
export function cleanPhoto(
	bytes: Uint8Array,
): { media_type: string; bytes: Uint8Array } | undefined {
	const cleaned = cleanImage(Buffer.from(bytes));
	return cleaned.ok
		? {
				media_type: cleaned.value.media_type,
				bytes: new Uint8Array(cleaned.value.data),
			}
		: undefined;
}

const NOT_A_PHOTO =
	"The file is not a JPEG, PNG or WebP photo that can be read.";

/** A photo's bytes to the phone: cleaned again on the way out, never cached (the app's hook). */
export function sendPhoto(
	reply: FastifyReply,
	stored: { bytes: Uint8Array } | undefined,
) {
	if (stored === undefined)
		return send(reply, 404, "not_found", "There is no such photo.");
	const photo = cleanPhoto(stored.bytes);
	if (photo === undefined)
		return send(reply, 422, "not_a_photo", "This photo cannot be shown.");
	return reply
		.header("content-type", photo.media_type)
		.header("content-disposition", "inline")
		.send(Buffer.from(photo.bytes));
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
		const form = await formOf(req, ["words"]);
		if (form === undefined)
			return send(
				reply,
				400,
				"bad_request",
				"Send one photo, and a few words of what it is.",
			);
		if (form.photo === undefined)
			return send(reply, 422, "not_a_photo", NOT_A_PHOTO);
		const words = form.fields.words ?? null;
		if (words !== null && clean(words) !== words)
			return send(reply, 422, "bad_words", "A card number is never kept.");
		const made = await proposeItem(services, { owner_words: words });
		if (!made.ok) return resale(reply, made, () => undefined);
		// FL-332 / review D1: the item exists now; a later refusal must not let a retry propose another.
		noteWritten(req, "some");
		const photo = await addPhoto(services, {
			item_id: made.value.item_id,
			bytes: form.photo.bytes,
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
			const form = await formOf(req, []);
			if (form === undefined)
				return send(reply, 400, "bad_request", "Send one photo.");
			if (form.photo === undefined)
				return send(reply, 422, "not_a_photo", NOT_A_PHOTO);
			const photo = await addPhoto(services, {
				item_id: req.params.id,
				bytes: form.photo.bytes,
			});
			return resale(reply, photo, (v) => ({
				item_id: req.params.id,
				photo_id: v.photo_id,
			}));
		},
	);
	app.get<{ Params: { id: string; photo_id: string } }>(
		"/stock/:id/photos/:photo_id",
		async (req, reply) => {
			const record = await stockRecord(services, req.params.id);
			// Only a photo of this item, still shown.
			if (!record?.photos.some((p) => p.id === req.params.photo_id))
				return send(reply, 404, "not_found", "There is no such photo.");
			return sendPhoto(reply, await photoBytes(services, req.params.photo_id));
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
