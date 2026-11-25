import type { FastifyInstance, FastifyReply } from "fastify";
import type { PhotoStore } from "../../adapters/photos/port.js";
import { MAX_PHOTO_BYTES } from "../../domain/office/photo_bytes.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import { getJob } from "../../services/office/job_views.js";
import {
	addPhoto,
	describePhoto,
	photosOfJob,
	readPhoto,
	removePhoto,
	sweepRemovedPhotos,
} from "../../services/office/photos.js";
import { readMultipart } from "./multipart.js";
import { type PageContext, renderMessage } from "./pages.js";
import { photosPage } from "./view_photos.js";

/*
 * A job's photos, behind the inspection login like every page. The photo page alone may show
 * images, and only this server's own. Every write is a same-origin POST, then a redirect.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const PHOTO_PAGE_CSP =
	"default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
/** Room for the form around the largest photo. */
const BODY_LIMIT = MAX_PHOTO_BYTES + 64 * 1024;

export function registerPhotoRoutes(
	app: FastifyInstance,
	ctx: PageContext,
	store: PhotoStore | undefined,
	sameOriginWrite: (header: string | string[] | undefined) => boolean,
): void {
	const { services } = ctx;
	const message = (reply: FastifyReply, status: number, text: string) =>
		reply
			.code(status)
			.type(HTML_TYPE)
			.send(
				renderMessage(ctx, status === 404 ? "Not found" : "Refused", text)
					.value,
			);
	const answer = (
		reply: FastifyReply,
		result: OwnerResult<unknown>,
		job: string,
	) =>
		result.ok
			? reply.redirect(`/jobs/${job}/photos`, 303)
			: message(
					reply,
					result.error.code === "not_found" ? 404 : 422,
					result.error.message,
				);

	app.addContentTypeParser(
		"multipart/form-data",
		{ parseAs: "buffer", bodyLimit: BODY_LIMIT },
		(_request, body, done) => done(null, body),
	);

	app.get<{ Params: { id: string } }>(
		"/jobs/:id/photos",
		async (request, reply) => {
			const job = await getJob(services, request.params.id);
			if (job === undefined) return message(reply, 404, "No such job.");
			return reply
				.header("content-security-policy", PHOTO_PAGE_CSP)
				.type(HTML_TYPE)
				.send(
					photosPage(
						job,
						await photosOfJob(services, job.id),
						store !== undefined,
						ctx.fmt,
					).value,
				);
		},
	);

	app.get<{ Params: { id: string } }>(
		"/job-photos/:id",
		async (request, reply) => {
			const photo =
				store === undefined
					? undefined
					: await readPhoto(services, store, request.params.id);
			if (photo === undefined) return message(reply, 404, "No such photo.");
			return reply.type(photo.media_type).send(Buffer.from(photo.bytes));
		},
	);

	app.post<{ Params: { id: string } }>(
		"/jobs/:id/photos",
		{ bodyLimit: BODY_LIMIT },
		async (request, reply) => {
			if (!sameOriginWrite(request.headers["sec-fetch-site"]))
				return reply.code(403).send("");
			if (store === undefined)
				return message(reply, 422, "No photo folder is set up.");
			const form = Buffer.isBuffer(request.body)
				? readMultipart(request.headers["content-type"], request.body)
				: undefined;
			if (form === undefined)
				return message(reply, 422, "Choose one photo and its stage.");
			return answer(
				reply,
				await addPhoto(services, store, {
					job_id: request.params.id,
					stage: form.fields.stage ?? "",
					caption: form.fields.caption ?? "",
					bytes: form.file,
				}),
				request.params.id,
			);
		},
	);

	app.post<{ Params: { id: string; photo: string; act: string } }>(
		"/jobs/:id/photos/:photo/:act",
		async (request, reply) => {
			if (!sameOriginWrite(request.headers["sec-fetch-site"]))
				return reply.code(403).send("");
			const { id, photo, act } = request.params;
			const own = (await photosOfJob(services, id)).some((p) => p.id === photo);
			if (!own || (act !== "remove" && act !== "describe"))
				return message(reply, 404, "No such photo.");
			if (act === "describe") {
				const fields = (request.body ?? {}) as Record<string, unknown>;
				return answer(
					reply,
					await describePhoto(services, {
						photo_id: photo,
						stage: String(fields.stage ?? ""),
						caption: String(fields.caption ?? ""),
					}),
					id,
				);
			}
			const removed = await removePhoto(services, { photo_id: photo });
			if (removed.ok && store !== undefined)
				await sweepRemovedPhotos(services, store);
			return answer(reply, removed, id);
		},
	);
}
