import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
	formatBpsForSpeech,
	moneyWithCode,
} from "../../domain/pricing/index.js";
import {
	type AnswerResult,
	answerEstimate,
	type LinkState,
	MAX_QUESTION,
	MAX_SIGNER_NAME,
	openEstimateLink,
} from "../../services/quotes/answers.js";
import type { CustomerEstimate } from "../../services/quotes/customer_view.js";
import { type SiteContext, send } from "./context.js";
import {
	admit,
	type Errors,
	errorSummary,
	type Fields,
	type FormIdentity,
	hiddenFields,
	input,
	readForm,
	textOf,
} from "./forms.js";
import { html, type SafeHtml } from "./html.js";
import { page, type Shell } from "./layout.js";
import { addressKey } from "./limits.js";

/*
 * The customer's estimate link (lane quotes, D-166, plan F-05): `/e/<token>`. A public page: it shows
 * the one version of the one estimate its token names, as services/quotes/customer_view.ts reads it,
 * and nothing else (no customer details, no other estimate, none of the owner's notes or costs). The
 * customer accepts by typing their name and ticking that they agree, or asks a question. Each form
 * carries the hash of exactly what the page showed; an estimate that changed since is refused.
 * Decision D5: a typed name, a tick and the recorded time are enough for now; ask counsel before the
 * first real customer (FL-270).
 */

const FORM = "estimate_answer";
const TOKEN = /^e1[a-z2-7]{64}$/;

function moneyOf(minor: number, currency: string): string {
	return moneyWithCode(minor, currency);
}

function dayWords(ctx: SiteContext, at: Date): string {
	const zone = ctx.services.config.locale.timezone;
	return new Intl.DateTimeFormat("en-CA", {
		dateStyle: "long",
		...(zone === undefined ? { timeZone: "UTC" } : { timeZone: zone }),
	}).format(at);
}

function whenWords(ctx: SiteContext, at: Date): string {
	const zone = ctx.services.config.locale.timezone;
	return new Intl.DateTimeFormat("en-CA", {
		dateStyle: "long",
		timeStyle: "short",
		...(zone === undefined ? { timeZone: "UTC" } : { timeZone: zone }),
	}).format(at);
}

function taxLine(v: CustomerEstimate): SafeHtml {
	if (v.tax_status === "added" && v.tax_minor !== null)
		return html`<tr><th scope="row">Tax${v.tax_rate_bps === null ? "" : ` (${formatBpsForSpeech(v.tax_rate_bps)})`}</th><td class="num">${moneyOf(v.tax_minor, v.currency)}</td></tr>`;
	if (v.tax_status === "included")
		return html`<tr><th scope="row">Tax</th><td class="num">Included</td></tr>`;
	return html`<tr><th scope="row">Tax</th><td class="num">Not included; we confirm it with you</td></tr>`;
}

/** The estimate as the customer reads it. */
function estimateBody(ctx: SiteContext, v: CustomerEstimate): SafeHtml {
	return html`<section aria-labelledby="estimate-title"><h1 id="estimate-title">Estimate ${v.number}: ${v.title}</h1>
<p class="lede">Version ${v.version}.${v.valid_until === null ? "" : ` It holds until ${dayWords(ctx, v.valid_until)}.`}</p>
<div class="scroll"><table><caption>What the work includes</caption>
<thead><tr><th scope="col">Item</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Price each</th><th scope="col" class="num">Amount</th></tr></thead>
<tbody>${v.lines.map(
		(l) =>
			html`<tr><th scope="row">${l.description}</th><td class="num">${l.quantity}${l.unit === "" ? "" : ` ${l.unit}`}</td><td class="num">${l.unit_minor === null ? "" : moneyOf(l.unit_minor, v.currency)}</td><td class="num">${moneyOf(l.amount_minor, v.currency)}</td></tr>`,
	)}</tbody></table></div>
<div class="scroll"><table><caption>Total</caption><tbody>
<tr><th scope="row">Subtotal</th><td class="num">${moneyOf(v.subtotal_minor, v.currency)}</td></tr>
${taxLine(v)}
<tr><th scope="row">Total</th><td class="num"><strong>${moneyOf(v.total_minor, v.currency)}</strong></td></tr>
</tbody></table></div>
${v.notes === null ? "" : html`<h2>Notes</h2><p class="terms">${v.notes}</p>`}
${v.terms === null ? "" : html`<h2>Terms</h2><p class="terms">${v.terms}</p>`}
<p>${ctx.services.config.pricing.quote_confirmation_line}</p></section>`;
}

function answerForms(
	ctx: SiteContext,
	token: string,
	v: CustomerEstimate,
	who: FormIdentity,
	fields: Fields,
	errors: Errors,
	words?: string,
): SafeHtml {
	const agreed = fields.get("agree") === "yes";
	const agreeError = errors.agree;
	return html`${errorSummary(errors, words)}
<section aria-labelledby="accept-title"><h2 id="accept-title">Accept this estimate</h2>
<p>Accepting records your name, the time and this exact version of the estimate. If the estimate changes, you will be asked to read it again.</p>
<form method="post" action="/e/${token}/accept">
${hiddenFields(ctx.visitors, FORM, who)}
<input type="hidden" name="shown" value="${v.version_hash}">
${input({ name: "signer_name", label: "Your full name", autocomplete: "name", required: true, max: MAX_SIGNER_NAME }, fields, errors)}
<div class="field"><label class="check"><input type="checkbox" id="agree" name="agree" value="yes"${agreed ? html` checked` : ""}${agreeError === undefined ? "" : html` aria-invalid="true" aria-describedby="agree-error"`}> I have read this estimate${v.terms === null ? "" : " and its terms"} and I accept it.</label>${agreeError === undefined ? "" : html`<span class="error" id="agree-error">${agreeError}</span>`}</div>
<p><button type="submit">Accept estimate ${v.number}</button></p>
</form></section>
<section aria-labelledby="ask-title"><h2 id="ask-title">Questions first?</h2>
<form method="post" action="/e/${token}/question">
${hiddenFields(ctx.visitors, FORM, who)}
<input type="hidden" name="shown" value="${v.version_hash}">
${input({ name: "question", label: "Your question", hint: "A person from the team answers. Please do not write card numbers here.", max: MAX_QUESTION, multiline: true }, fields, errors)}
<p><button type="submit" class="plain">Send my question</button></p>
</form></section>`;
}

function statePage(
	ctx: SiteContext,
	shell: Shell,
	state: Exclude<LinkState, { status: "open" }>,
	extra?: SafeHtml,
): { body: SafeHtml; status: number } {
	const wrap = (title: string, body: SafeHtml, status = 200) => ({
		status,
		body: page(shell, { title, path: "", personal: true, body }),
	});
	switch (state.status) {
		case "ended":
			return wrap(
				"This link has ended",
				html`<section><h1>This link has ended</h1><p class="lede">The link is not one of ours, was changed, or is too old. Ask us for a new one; you can <a href="/contact">reach us here</a>.</p></section>`,
				410,
			);
		case "changed":
			return wrap(
				"This estimate has changed",
				html`<section><h1>This estimate has changed</h1><p class="lede">We have changed the estimate since this link was made, so it cannot be accepted here. Ask us for the new version; you can <a href="/contact">reach us here</a>.</p></section>`,
				409,
			);
		case "expired":
			return wrap(
				"This estimate's last day is over",
				html`${estimateBody(ctx, state.view)}<div class="notice" role="status"><p>Its last day is over, so it cannot be accepted here. Ask us for a new one; you can <a href="/contact">reach us here</a>.</p></div>`,
			);
		case "closed":
			return wrap(
				"This estimate is closed",
				html`${estimateBody(ctx, state.view)}<div class="notice" role="status"><p>This estimate is no longer open for acceptance here. You can <a href="/contact">reach us here</a>.</p></div>`,
			);
		case "accepted":
			return wrap(
				"Estimate accepted",
				html`${extra ?? ""}<div class="notice good" role="status"><p>Accepted by ${state.signer_name} on ${whenWords(ctx, state.answered_at)}. Thank you. We will be in touch about the next steps.</p></div>${estimateBody(ctx, state.view)}`,
			);
	}
}

const WORDS: Record<
	Exclude<AnswerResult, { ok: true }>["code"],
	{ field?: string; text: string }
> = {
	ended: { text: "This link has ended." },
	changed: { text: "The estimate has changed since this page was shown." },
	closed: { text: "This estimate is no longer open here." },
	expired: { text: "This estimate's last day is over." },
	already_accepted: { text: "This estimate was already accepted." },
	bad_name: {
		field: "signer_name",
		text: "Type your full name in letters, at least 2 characters.",
	},
	not_agreed: {
		field: "agree",
		text: "Tick the box to say you have read the estimate and accept it.",
	},
	bad_question: {
		field: "question",
		text: `Write your question in 2 to ${MAX_QUESTION} characters.`,
	},
};

export function registerEstimateLinkRoutes(
	app: FastifyInstance,
	ctx: SiteContext,
): void {
	const uuid = () => ctx.services.ids.uuid();

	async function show(
		request: FastifyRequest,
		reply: FastifyReply,
		token: string,
		fields: Fields = new Map(),
		errors: Errors = {},
		words?: string,
		status = 200,
		who?: FormIdentity,
	) {
		const shell = await ctx.shell();
		const state = TOKEN.test(token)
			? await openEstimateLink(ctx.services, token)
			: ({ status: "ended" } as const);
		if (state.status !== "open") {
			const shown = statePage(ctx, shell, state);
			return send(reply, shown.body, shown.status);
		}
		const visitor = who?.visitor ?? ctx.visitors.ensure(request, reply);
		return send(
			reply,
			page(shell, {
				title: `Estimate ${state.view.number}`,
				path: "",
				personal: true,
				body: html`${estimateBody(ctx, state.view)}${answerForms(ctx, token, state.view, who ?? { visitor, submission: uuid() }, fields, errors, words)}`,
			}),
			status,
		);
	}

	app.get<{ Params: { token: string } }>("/e/:token", async (request, reply) =>
		show(request, reply, request.params.token),
	);

	const answer =
		(kind: "accepted" | "question") =>
		async (
			request: FastifyRequest<{ Params: { token: string } }>,
			reply: FastifyReply,
		) => {
			const { token } = request.params;
			const form = readForm(request);
			if (form === null || !TOKEN.test(token))
				return show(request, reply, token, new Map(), {}, undefined, 400);
			const { fields } = form;
			const admitted = admit(
				{ visitors: ctx.visitors, limiter: ctx.limiter, uuid },
				request,
				reply,
				FORM,
				fields,
				"submission",
				{ quick: true },
			);
			if (!admitted.ok)
				return show(
					request,
					reply,
					token,
					fields,
					{},
					admitted.words,
					admitted.status,
					admitted.who,
				);
			ctx.limiter.count("submission", request.ip);
			const shown = textOf(fields, "shown");
			const address = addressKey(request.ip);
			const result =
				kind === "accepted"
					? await answerEstimate(ctx.services, {
							kind,
							token,
							shown_hash: shown,
							signer_name: fields.get("signer_name") ?? "",
							agreed: fields.get("agree") === "yes",
							address,
						})
					: await answerEstimate(ctx.services, {
							kind,
							token,
							shown_hash: shown,
							question: fields.get("question") ?? "",
							address,
						});
			const shell = await ctx.shell();
			if (result.ok) {
				if (result.state.status === "accepted") {
					const done = statePage(ctx, shell, result.state);
					return send(reply, done.body, 200);
				}
				return send(
					reply,
					page(shell, {
						title: "Question received",
						path: "",
						personal: true,
						body: html`<section><h1>We have your question</h1><p class="lede">A person from the team will answer it. The estimate stays open until then.</p><p class="actions"><a class="btn" href="/e/${token}">Back to the estimate</a></p></section>`,
					}),
				);
			}
			const words = WORDS[result.code];
			if (words.field !== undefined && result.state.status === "open")
				return show(
					request,
					reply,
					token,
					fields,
					{ [words.field]: words.text },
					undefined,
					422,
					admitted.who,
				);
			if (result.state.status === "open")
				// The page they saw is not the estimate now: show the one that is, and say so.
				return show(
					request,
					reply,
					token,
					new Map(),
					{},
					`${words.text} Please read it again before you answer.`,
					409,
				);
			const page2 = statePage(
				ctx,
				shell,
				result.state,
				html`<div class="notice bad" role="alert"><p>${words.text}</p></div>`,
			);
			return send(
				reply,
				page2.body,
				result.code === "already_accepted"
					? 200
					: page2.status === 200
						? 409
						: page2.status,
			);
		};

	app.post<{ Params: { token: string } }>(
		"/e/:token/accept",
		answer("accepted"),
	);
	app.post<{ Params: { token: string } }>(
		"/e/:token/question",
		answer("question"),
	);
}
