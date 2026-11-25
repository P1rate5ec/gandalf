import type { FastifyInstance } from "fastify";
import { fileEstimate } from "../../services/website/estimates.js";
import { MAX_PHOTO_BYTES, MAX_PHOTOS } from "../../services/website/photos.js";
import { type SiteContext, send } from "./context.js";
import {
	admit,
	contactInputs,
	type Errors,
	errorSummary,
	type Fields,
	type FormIdentity,
	hiddenFields,
	input,
	readContact,
	readForm,
	replyChoice,
	select,
	TOO_MANY,
	textOf,
} from "./forms.js";
import { html, type SafeHtml } from "./html.js";
import { page, type Shell } from "./layout.js";
import { addressKey } from "./limits.js";
import { messagePage } from "./pages.js";
import { visitorId } from "./visitor.js";

/** The estimate form. Without photos or scripts it is one ordinary form. */

const FORM = "estimate";
const UPLOAD_LIMIT = MAX_PHOTOS * MAX_PHOTO_BYTES + 256 * 1024;
/** Whole forms held in memory at once, from everybody and from one visitor's address. */
const MAX_UPLOADS = 12;
const MAX_UPLOADS_EACH = 2;
const OTHER = "Something else";

function estimatePage(
	ctx: SiteContext,
	shell: Shell,
	who: FormIdentity,
	fields: Fields,
	errors: Errors = {},
	words?: string,
): SafeHtml {
	const { services } = ctx.facts;
	const bad = words !== undefined || Object.keys(errors).length > 0;
	return page(shell, {
		title: bad ? "Please check: request an estimate" : "Request an estimate",
		path: "/estimate",
		body: html`<section><h1>Request an estimate</h1>
<p class="lede">Tell us about the work. A person from the team reads every request.</p></section>
${errorSummary(errors, words)}
<form method="post" action="/estimate" enctype="multipart/form-data">
${hiddenFields(ctx.visitors, FORM, who)}
<fieldset><legend>The work</legend>
${
	services.length === 0
		? input(
				{
					name: "job_type",
					label: "What do you need done?",
					required: true,
					max: 120,
				},
				fields,
				errors,
			)
		: select(
				{
					name: "job_type",
					label: "What do you need done?",
					choices: [...services.map((s) => s.name), OTHER].map((name) => ({
						value: name,
						label: name,
					})),
				},
				fields,
				errors,
			)
}
${input({ name: "location", label: "Where is the work?", hint: "Street address or nearest crossing, and town.", autocomplete: "street-address", max: 300 }, fields, errors)}
${input({ name: "timing", label: "When would you like it done?", hint: "For example: next month, or no rush.", max: 300 }, fields, errors)}
${input({ name: "details", label: "Anything that helps us", hint: "Sizes, materials, access. Please do not write card numbers here.", max: 2000, multiline: true }, fields, errors)}
<div class="field"><label for="photos">Photos</label><span class="hint" id="photos-hint">Up to ${MAX_PHOTOS}, JPEG, PNG or WebP, ${MAX_PHOTO_BYTES / 1024 / 1024} MB each. We remove the place and time stored inside them.</span><input type="file" id="photos" name="photos" multiple accept="image/jpeg,image/png,image/webp" aria-describedby="photos-hint"></div>
</fieldset>
<fieldset><legend>How to reach you</legend>
${contactInputs(fields, errors)}
${replyChoice(fields, errors)}
</fieldset>
<p class="muted">We use this to answer your request. See <a href="/privacy">Privacy</a>.</p>
<p><button type="submit">Send the request</button></p>
</form>`,
	});
}

const formKey = (who: FormIdentity): string =>
	visitorId(who.visitor, `estimate ${who.submission}`);

function readEstimate(ctx: SiteContext, fields: Fields) {
	const contact = readContact(fields, ctx.services.config, {
		phone: false,
		email: false,
	});
	const errors = { ...contact.errors };
	const bounded = (name: string, max: number, label: string) => {
		const value = textOf(fields, name);
		if (value.length > max)
			errors[name] = `${label} is too long. Keep it under ${max} characters.`;
		return value === "" ? undefined : value;
	};
	const job_type = bounded("job_type", 120, "The kind of work");
	if (job_type === undefined) errors.job_type = "Say what you need done.";
	const details = bounded("details", 1900, "That text");
	const said =
		contact.extension === null
			? details
			: [details, `Phone extension ${contact.extension}.`]
					.filter((v) => v !== undefined)
					.join("\n");
	return {
		errors,
		value: {
			...contact.details,
			reply_by: contact.reply_by,
			job_type: job_type ?? "",
			location: bounded("location", 300, "The place"),
			timing: bounded("timing", 300, "The time"),
			details: said,
		},
	};
}

function sentPage(
	ctx: SiteContext,
	shell: Shell,
	out: { urgent: boolean; photos_kept: number; photos_refused: number },
	reply_by: string,
): SafeHtml {
	const { emergency } = ctx.services.config;
	const how =
		reply_by === "email"
			? "by email"
			: reply_by === "sms"
				? "by text message"
				: "by phone";
	return page(shell, {
		title: "Request received",
		path: "",
		personal: true,
		body: html`<section><h1>We have your request</h1>
${out.urgent ? html`<div class="notice bad" role="alert"><p>${emergency.script_text}</p></div>` : ""}
<p class="lede">A person from the team will get back to you ${how}.</p>
${out.photos_kept > 0 ? html`<p>${out.photos_kept === 1 ? "1 photo is" : `${out.photos_kept} photos are`} with your request.</p>` : ""}
${out.photos_refused > 0 ? html`<div class="notice"><p>${out.photos_refused === 1 ? "1 file was" : `${out.photos_refused} files were`} not kept: only JPEG, PNG and WebP pictures up to ${MAX_PHOTO_BYTES / 1024 / 1024} MB, ${MAX_PHOTOS} at most. Your request itself was received.</p></div>` : ""}
<p class="actions"><a class="btn" href="/book">${ctx.facts.can_choose_times ? "Choose a visit time now" : "Ask for a visit"}</a><a class="btn plain" href="/">Back to the start</a></p></section>`,
	});
}

export function registerEstimateRoutes(
	app: FastifyInstance,
	ctx: SiteContext,
): void {
	const uuid = () => ctx.services.ids.uuid();
	app.get("/estimate", async (request, reply) => {
		const visitor = ctx.visitors.ensure(request, reply);
		return send(
			reply,
			estimatePage(
				ctx,
				await ctx.shell(),
				{ visitor, submission: uuid() },
				new Map(),
			),
		);
	});
	const uploads = new Map<string, number>();
	void app.register(async (scope) => {
		scope.addContentTypeParser(
			"multipart/form-data",
			{ parseAs: "buffer", bodyLimit: UPLOAD_LIMIT },
			(_request, body, done) => done(null, body),
		);
		scope.addHook("onRequest", async (request, reply) => {
			// Before a byte of the body is read.
			if (
				ctx.limiter.isOver("submission", request.ip) ||
				ctx.limiter.isOver("attempt", request.ip)
			)
				return send(
					reply,
					messagePage(await ctx.shell(), "Please wait", TOO_MANY),
					429,
				);
			if (!/^multipart\//i.test(request.headers["content-type"] ?? ""))
				return undefined;
			const from = addressKey(request.ip);
			const own = uploads.get(from) ?? 0;
			const all = [...uploads.values()].reduce((sum, n) => sum + n, 0);
			if (own >= MAX_UPLOADS_EACH || all >= MAX_UPLOADS)
				return send(
					reply,
					messagePage(
						await ctx.shell(),
						"One moment",
						"We are receiving several requests right now. Go back and send yours again in a minute; what you typed is still there.",
					),
					503,
				);
			uploads.set(from, own + 1);
			reply.raw.once("close", () => {
				const left = (uploads.get(from) ?? 1) - 1;
				if (left > 0) uploads.set(from, left);
				else uploads.delete(from);
				// Never sent to the end: one form more, so that it cannot be tried without end.
				if (!request.raw.complete) ctx.limiter.count("attempt", request.ip);
			});
			return undefined;
		});
		scope.post("/estimate", async (request, reply) => {
			const shell = await ctx.shell();
			const form = readForm(request);
			if (form === null)
				return send(
					reply,
					messagePage(
						shell,
						"That did not work",
						"The form could not be read. Please go back and send it again.",
					),
					400,
				);
			const { fields, files } = form;
			const admitted = admit(
				{ visitors: ctx.visitors, limiter: ctx.limiter, uuid },
				request,
				reply,
				FORM,
				fields,
				"submission",
				{ key: formKey },
			);
			if (!admitted.ok)
				return send(
					reply,
					estimatePage(ctx, shell, admitted.who, fields, {}, admitted.words),
					admitted.status,
				);
			const { value, errors } = readEstimate(ctx, fields);
			if (Object.keys(errors).length > 0)
				return send(
					reply,
					estimatePage(ctx, shell, admitted.who, fields, errors),
					422,
				);
			const key = formKey(admitted.who);
			ctx.limiter.countOnce("submission", request.ip, key);
			const out = await fileEstimate(
				ctx.services,
				{ photos: ctx.photos, lexicon: ctx.lexicon },
				{
					...value,
					submission_key: key,
					photos: files,
				},
			);
			return send(reply, sentPage(ctx, shell, out, value.reply_by));
		});
	});
}
