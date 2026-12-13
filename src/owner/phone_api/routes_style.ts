import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CHANGE_WORDS, type Change } from "../../domain/style/index.js";
import {
	addStyleSample,
	MAX_SAMPLE,
	previewStyle,
	readStyle,
	resetStyle,
	restyleWaiting,
	type StyleView,
	saveStyleOverrides,
	setStyleEnabled,
	styledTemplateDraft,
} from "../../services/owner/style.js";
import { type PhoneContext, send } from "./app.js";
import { messageNow } from "./approvals.js";
import { sha, switchBody } from "./schemas.js";
import { clean, holdsCard, isoOrNull } from "./shapes.js";

/*
 * The "style" section of docs/mobile/api-contract.md (D-155): the owner's writing style, seen,
 * set, reset, switched, taught by a pasted sample, tried on words, and put on a message that waits
 * or on a follow-up's wording. Every styled message still waits for his yes to its exact bytes.
 */

const overridesBody = z.strictObject({ overrides: z.unknown() });
const resetBody = z.strictObject({ confirm: z.literal(true) });
const sampleBody = z.strictObject({
	text: z.string().trim().min(1).max(MAX_SAMPLE),
});
const previewBody = z.strictObject({
	text: z.string().trim().min(1).max(2000),
	channel: z.enum(["sms", "email"]).default("sms"),
});
const restyleBody = z.strictObject({ shown_sha256: sha });
const templateBody = z.strictObject({
	trigger_id: z.string().min(1).max(60),
	channel: z.enum(["sms", "email"]),
});

/** The view the phone shows; the same parts the computer's settings page shows. */
export function styleShape(view: StyleView) {
	return {
		enabled: view.enabled,
		ready: view.ready,
		evidence: view.evidence,
		learned: view.learned,
		overrides: view.overrides,
		effective: view.effective,
		updated_at: isoOrNull(view.updated_at),
	};
}

const changesShape = (changes: readonly Change[]) =>
	changes.map((code) => ({ code, words: CHANGE_WORDS[code] }));

export function registerStyle(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;

	app.get("/style", async () => styleShape(await readStyle(services)));

	app.post("/style", async (req, reply) => {
		const body = overridesBody.safeParse(req.body);
		if (!body.success)
			return send(reply, 400, "bad_request", "Send { overrides: {...} }.");
		const saved = await saveStyleOverrides(services, body.data.overrides);
		if (!saved.ok)
			return send(
				reply,
				422,
				"bad_style",
				saved.error.code === "invalid_input"
					? saved.error.message
					: "These settings cannot be kept.",
			);
		return styleShape(saved.value);
	});

	app.post("/style/switch", async (req, reply) => {
		const body = switchBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send { on: true } or { on: false }.",
			);
		return styleShape(await setStyleEnabled(services, body.data.on));
	});

	app.post("/style/reset", async (req, reply) => {
		const body = resetBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send { confirm: true } to forget your style.",
			);
		return styleShape(await resetStyle(services));
	});

	app.post("/style/samples", async (req, reply) => {
		const body = sampleBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				`Paste 1 to ${MAX_SAMPLE} characters of a message you wrote.`,
			);
		if (holdsCard(body.data.text))
			return send(reply, 422, "bad_words", "A card number is never used.");
		const added = await addStyleSample(services, body.data.text);
		if (!added.ok)
			return send(reply, 400, "bad_request", "That sample cannot be used.");
		return styleShape(added.value);
	});

	app.post("/style/preview", async (req, reply) => {
		const body = previewBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send 1 to 2000 characters and sms or email.",
			);
		if (holdsCard(body.data.text))
			return send(reply, 422, "bad_words", "A card number is never used.");
		const shown = await previewStyle(services, body.data);
		return {
			enabled: shown.enabled,
			before: clean(shown.before),
			after: clean(shown.after),
			changes: changesShape(shown.changes),
			avoided: shown.avoided,
		};
	});

	// Puts the style on a message that waits, as the owner's own change of its words.
	app.post<{ Params: { id: string } }>(
		"/style/messages/:id",
		async (req, reply) => {
			const body = restyleBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the hash of what you saw.",
				);
			if (ctx.messages === undefined)
				return send(
					reply,
					503,
					"unavailable",
					"Messages cannot be changed now.",
				);
			const now = await messageNow(ctx, req.params.id);
			if (now === undefined)
				return send(reply, 404, "not_found", "No such message waits.");
			if (now.payload_sha256 !== body.data.shown_sha256)
				return { outcome: "changed" };
			const done = await restyleWaiting(services, {
				message_id: req.params.id,
				content_sha256: now.content_sha256,
			});
			if (done.ok)
				return {
					outcome: "restyled",
					approval_id: `message:${req.params.id}`,
					changes: changesShape(done.value.changes),
				};
			switch (done.error.code) {
				case "off":
					return send(
						reply,
						409,
						"style_off",
						"Your writing style is off. Turn it on first.",
					);
				case "nothing_to_change":
					return { outcome: "unchanged" };
				case "has_document":
					return send(
						reply,
						409,
						"has_document",
						"This message carries a document: its words are made with the document.",
					);
				case "not_found":
					return send(reply, 404, "not_found", "No such message waits.");
				default:
					return { outcome: "changed" };
			}
		},
	);

	// A styled draft of a follow-up's wording; it is approved on the computer like any wording.
	app.post("/style/templates", async (req, reply) => {
		const body = templateBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the follow-up's trigger_id and sms or email.",
			);
		const made = await styledTemplateDraft(services, body.data);
		if (made.ok)
			return {
				template_id: made.value.template_id,
				version: made.value.version,
				body: made.value.body,
				changes: changesShape(made.value.changes),
				state: "draft",
			};
		switch (made.error.code) {
			case "off":
				return send(
					reply,
					409,
					"style_off",
					"Your writing style is off. Turn it on first.",
				);
			case "nothing_to_change":
				return { outcome: "unchanged" };
			case "not_found":
				return send(
					reply,
					404,
					"not_found",
					"There is no follow-up of that name.",
				);
			default:
				return send(reply, 422, "bad_style", "That wording cannot be made.");
		}
	});
}
