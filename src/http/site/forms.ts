import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { BusinessConfig } from "../../config/business.js";
import {
	normalizeEmail,
	normalizeName,
	normalizePhone,
} from "../../domain/contact/index.js";
import type { ReplyBy } from "../../services/website/replies.js";
import type { VisitorDetails } from "../../services/website/submissions.js";
import { html, type SafeHtml } from "./html.js";
import type { SiteLimit, SiteLimiter } from "./limits.js";
import { boundaryOf, parseMultipart } from "./multipart.js";
import type { Visitors } from "./visitor.js";

/** What every form of the site shares: its hidden fields, its checks and its inputs. */

export type Fields = ReadonlyMap<string, string>;
export type Errors = Readonly<Record<string, string>>;

/** A field no person sees. It holds nothing unless a program fills in everything. */
const DECOY = "company_site";
const SUBMISSION = /^[A-Za-z0-9_-]{16,64}$/;

export function textOf(fields: Fields, name: string): string {
	return (fields.get(name) ?? "").trim();
}

/** The fields (and files) of a form, whichever way the browser sent them; null when unreadable. */
export function readForm(
	request: FastifyRequest,
): { fields: Fields; files: readonly Buffer[] } | null {
	const type = request.headers["content-type"] ?? "";
	if (Buffer.isBuffer(request.body)) {
		const boundary = boundaryOf(type);
		const parsed =
			boundary === null ? null : parseMultipart(request.body, boundary);
		return parsed === null
			? null
			: { fields: parsed.fields, files: parsed.files.map((f) => f.data) };
	}
	if (typeof request.body !== "string") return null;
	const fields = new Map<string, string>();
	for (const [name, value] of new URLSearchParams(request.body))
		if (!fields.has(name) && value.length <= 16_384) fields.set(name, value);
	return { fields, files: [] };
}

export interface FormIdentity {
	readonly visitor: string;
	readonly submission: string;
}

/** The hidden fields. `submission` stays the same while one form is being corrected. */
export function hiddenFields(
	visitors: Visitors,
	form: string,
	who: FormIdentity,
): SafeHtml {
	return html`<input type="hidden" name="token" value="${visitors.formToken(who.visitor, form)}"><input type="hidden" name="submission" value="${who.submission}"><div class="decoy" aria-hidden="true"><label for="${DECOY}">Leave this empty</label><input type="text" id="${DECOY}" name="${DECOY}" tabindex="-1" autocomplete="off"></div>`;
}

export type Admission =
	| { readonly ok: true; readonly who: FormIdentity }
	| {
			readonly ok: false;
			readonly who: FormIdentity;
			readonly status: 403 | 422 | 429;
			readonly words: string;
	  };

export const TOO_MANY =
	"Too many requests came from your connection. Please wait a while, or reach us another way.";

/**
 * Whether a form that arrived may be acted on. A refusal always keeps what the visitor typed: the
 * page comes back filled in, and one more press sends it.
 */
export function admit(
	deps: {
		visitors: Visitors;
		limiter: SiteLimiter;
		uuid: () => string;
	},
	request: FastifyRequest,
	reply: FastifyReply,
	form: string,
	fields: Fields,
	limit: SiteLimit,
	/** A page that only asks for a yes may be answered at once. */
	options: {
		quick?: boolean;
		/** Names this one form of this visitor: sent again, it is not a new try. */
		key?: (who: FormIdentity) => string;
	} = {},
): Admission {
	const known = deps.visitors.of(request);
	const given = fields.get("submission") ?? "";
	const who = {
		visitor: known ?? deps.visitors.ensure(request, reply),
		submission: SUBMISSION.test(given) ? given : deps.uuid(),
	};
	const no = (status: 403 | 422 | 429, words: string): Admission => ({
		ok: false,
		who,
		status,
		words,
	});
	const isRepeat =
		options.key !== undefined && deps.limiter.isRepeat(options.key(who));
	if (!isRepeat && deps.limiter.isOver(limit, request.ip))
		return no(429, TOO_MANY);
	deps.limiter.count("attempt", request.ip);
	if (limit !== "attempt" && deps.limiter.isOver("attempt", request.ip))
		return no(429, TOO_MANY);
	const check =
		known === undefined
			? "not_ours"
			: deps.visitors.checkForm(known, form, fields.get("token") ?? "");
	if (check === "too_fast" && options.quick !== true)
		return no(422, "That was quick. Please check the form and send it again.");
	if (check !== "ok" && check !== "too_fast")
		return no(
			403,
			"This form was open for too long, or your browser keeps no cookies. Nothing is lost: please send it again.",
		);
	if (textOf(fields, DECOY) !== "")
		return no(
			422,
			"A field that must stay empty was filled in, perhaps by your browser. Please send it again.",
		);
	return { ok: true, who };
}

interface InputOptions {
	readonly name: string;
	readonly label: string;
	readonly type?: "text" | "tel" | "email";
	readonly hint?: string;
	readonly autocomplete?: string;
	readonly required?: boolean;
	readonly max: number;
	readonly multiline?: boolean;
}

/** The visitor's own answers carried through a read-back page. */
export function carried(fields: Fields, names: readonly string[]): SafeHtml[] {
	return names.map(
		(name) =>
			html`<input type="hidden" name="${name}" value="${textOf(fields, name)}">`,
	);
}

/** One labelled input with its hint and its error tied to it. */
export function input(
	options: InputOptions,
	fields: Fields,
	errors: Errors,
): SafeHtml {
	const { name } = options;
	const value = fields.get(name) ?? "";
	const error = errors[name];
	const described = [
		...(options.hint === undefined ? [] : [`${name}-hint`]),
		...(error === undefined ? [] : [`${name}-error`]),
	].join(" ");
	const shared = html`id="${name}" name="${name}" maxlength="${options.max}"${options.required === true ? html` required` : ""}${options.autocomplete === undefined ? "" : html` autocomplete="${options.autocomplete}"`}${described === "" ? "" : html` aria-describedby="${described}"`}${error === undefined ? "" : html` aria-invalid="true"`}`;
	return html`<div class="field"><label for="${name}">${options.label}</label>${options.hint === undefined ? "" : html`<span class="hint" id="${name}-hint">${options.hint}</span>`}${
		options.multiline === true
			? html`<textarea ${shared}>${value}</textarea>`
			: html`<input type="${options.type ?? "text"}" ${shared} value="${value}">`
	}${error === undefined ? "" : html`<span class="error" id="${name}-error">${error}</span>`}</div>`;
}

export function select(
	options: {
		name: string;
		label: string;
		choices: readonly { value: string; label: string }[];
	},
	fields: Fields,
	errors: Errors,
): SafeHtml {
	const { name } = options;
	const error = errors[name];
	return html`<div class="field"><label for="${name}">${options.label}</label><select id="${name}" name="${name}"${error === undefined ? "" : html` aria-invalid="true" aria-describedby="${name}-error"`}>${options.choices.map(
		(c) =>
			html`<option value="${c.value}"${fields.get(name) === c.value ? html` selected` : ""}>${c.label}</option>`,
	)}</select>${error === undefined ? "" : html`<span class="error" id="${name}-error">${error}</span>`}</div>`;
}

/** The notice above a form that came back: what is wrong, each line a link to its field. */
export function errorSummary(errors: Errors, words?: string): SafeHtml {
	const entries = Object.entries(errors);
	if (entries.length === 0 && words === undefined) return html``;
	return html`<div class="notice bad" role="alert" tabindex="-1">${words === undefined ? html`<p>Please check the form:</p>` : html`<p>${words}</p>`}${
		entries.length === 0
			? ""
			: html`<ul>${entries.map(([name, text]) => html`<li><a href="#${name}">${text}</a></li>`)}</ul>`
	}</div>`;
}

/** Name, phone and email: the same three inputs on every form. */
export function contactInputs(fields: Fields, errors: Errors): SafeHtml {
	return html`${input({ name: "full_name", label: "Your name", autocomplete: "name", required: true, max: 120 }, fields, errors)}
${input({ name: "phone", label: "Phone", type: "tel", autocomplete: "tel", max: 40 }, fields, errors)}
${input({ name: "email", label: "Email", type: "email", autocomplete: "email", max: 254 }, fields, errors)}`;
}

export function replyChoice(fields: Fields, errors: Errors): SafeHtml {
	return select(
		{
			name: "reply_by",
			label: "How should we reply?",
			choices: [
				{ value: "email", label: "By email" },
				{ value: "sms", label: "By text message" },
				{ value: "phone", label: "By phone call" },
			],
		},
		fields,
		errors,
	);
}

const replyBySchema = z.enum(["email", "sms", "phone"]);

export interface ReadDetails {
	readonly details: VisitorDetails;
	readonly reply_by: ReplyBy;
	/** A phone extension has no field of its own on a contact. */
	readonly extension: string | null;
	readonly errors: Record<string, string>;
}

/** The three contact fields, checked on the server whatever the browser checked. */
export function readContact(
	fields: Fields,
	config: BusinessConfig,
	need: { phone: boolean; email: boolean },
): ReadDetails {
	const errors: Record<string, string> = {};
	const name = normalizeName(textOf(fields, "full_name"));
	if (!name.ok) errors.full_name = "Enter your name.";
	let phone: VisitorDetails["phone"];
	let extension: string | null = null;
	const typedPhone = textOf(fields, "phone");
	if (typedPhone !== "") {
		const parsed = normalizePhone(
			typedPhone,
			config.locale.default_country ?? null,
		);
		if (parsed.ok) {
			phone = { e164: parsed.value.e164 };
			extension = parsed.value.extension;
		} else if (
			parsed.error.code === "country_unknown" &&
			parsed.error.digits !== undefined
		)
			phone = { raw: parsed.error.digits };
		else errors.phone = "Enter a phone number we can call.";
	}
	let email: string | undefined;
	const typedEmail = textOf(fields, "email");
	if (typedEmail !== "") {
		const parsed = normalizeEmail(typedEmail);
		if (parsed.ok) email = parsed.value;
		else errors.email = "Enter an email address, such as name@example.com.";
	}
	if (need.phone && typedPhone === "")
		errors.phone = "Enter your phone number.";
	if (need.email && typedEmail === "")
		errors.email = "Enter your email address.";
	if (typedPhone === "" && typedEmail === "" && !need.phone && !need.email)
		errors.phone = "Enter a phone number or an email address.";
	const chosen = replyBySchema.safeParse(textOf(fields, "reply_by"));
	let reply_by: ReplyBy = chosen.success ? chosen.data : "email";
	if (!chosen.success && email === undefined) reply_by = "phone";
	if (reply_by === "email" && email === undefined && errors.email === undefined)
		errors.email = "To reply by email we need your email address.";
	if (reply_by !== "email" && phone === undefined && errors.phone === undefined)
		errors.phone = "To reply by text or phone we need your phone number.";
	if (reply_by === "sms" && phone !== undefined && "raw" in phone)
		errors.phone =
			"To reply by text, write the number with its country code, such as +1.";
	return {
		details: { full_name: name.ok ? name.value : "", phone, email },
		reply_by,
		extension,
		errors,
	};
}
