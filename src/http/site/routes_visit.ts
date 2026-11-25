import type { FastifyInstance, FastifyReply } from "fastify";
import { formatSlotForSpeech } from "../../domain/scheduling/index.js";
import { checkSlot } from "../../services/booking.js";
import type { FoundVisit } from "../../services/visit_number.js";
import {
	askToChangeVisit,
	cancelVisit,
	changesAreSelfService,
	findVisit,
	moveVisit,
} from "../../services/website/visits.js";
import { type SiteContext, send } from "./context.js";
import {
	admit,
	carried,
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
	TOO_MANY,
	textOf,
} from "./forms.js";
import { html, type SafeHtml } from "./html.js";
import { page, type Shell } from "./layout.js";
import { messagePage } from "./pages.js";
import { pageStart, slotChoices, slotPage } from "./slots.js";
import { visitorId } from "./visitor.js";

/*
 * Moving or cancelling a visit with its number. Every step proves the number again. A number that
 * does not match, one that may not be tried any more, and a business that handles changes itself
 * all end at the same page: a message to the team.
 */

const FORM = "visit";
const NO_MATCH =
	"We could not change a visit with that number here. Check the number, or send the team a message below.";

const messageKey = (who: FormIdentity): string =>
	visitorId(who.visitor, `change ${who.submission}`);
/** The word that this visitor's number matched: it is of no use with any other number. */
const provedField = (ctx: SiteContext, who: FormIdentity, number: string) =>
	html`<input type="hidden" name="proved" value="${ctx.visitors.readBack(who.visitor, ["found", number])}">`;

function numberForm(
	ctx: SiteContext,
	who: FormIdentity,
	fields: Fields,
): SafeHtml {
	return html`<form method="post" action="/visit">
${hiddenFields(ctx.visitors, FORM, who)}
${input({ name: "visit_number", label: "Visit number", hint: "Eight digits, given when the visit was booked.", required: true, max: 20 }, fields, {})}
<p class="actions"><button type="submit" name="step" value="find">Find my visit</button></p>
</form>`;
}

function messageForm(
	ctx: SiteContext,
	who: FormIdentity,
	fields: Fields,
	errors: Errors,
): SafeHtml {
	return html`<form method="post" action="/visit">
${hiddenFields(ctx.visitors, FORM, who)}
<fieldset><legend>Message the team about a visit</legend>
${input({ name: "message", label: "What should change?", hint: "Say which visit, and when suits you.", required: true, max: 1000, multiline: true }, fields, errors)}
${contactInputs(fields, errors)}
${replyChoice(fields, errors)}
</fieldset>
<p><button type="submit" name="step" value="message">Send the message</button></p>
</form>`;
}

function startPage(
	ctx: SiteContext,
	shell: Shell,
	who: FormIdentity,
	fields: Fields = new Map(),
	options: { errors?: Errors; words?: string | undefined } = {},
): SafeHtml {
	const self = changesAreSelfService(ctx.services);
	return page(shell, {
		title: "Move or cancel a visit",
		path: "/visit",
		personal: true,
		body: html`<section><h1>Move or cancel a visit</h1></section>
${errorSummary(options.errors ?? {}, options.words)}
${self ? html`<section>${numberForm(ctx, who, fields)}</section>` : html`<p class="lede">The team makes changes to visits. Send them a message.</p>`}
<section>${messageForm(ctx, who, fields, options.errors ?? {})}</section>`,
	});
}

export function registerVisitRoutes(
	app: FastifyInstance,
	ctx: SiteContext,
): void {
	const { services } = ctx;
	const uuid = () => services.ids.uuid();
	const labelOf = (visit: { starts_at: Date; ends_at: Date }) =>
		formatSlotForSpeech(
			visit,
			services.config.locale.timezone ?? "UTC",
			services.clock.now(),
		);

	app.get("/visit", async (request, reply) => {
		const visitor = ctx.visitors.ensure(request, reply);
		return send(
			reply,
			startPage(ctx, await ctx.shell(), { visitor, submission: uuid() }),
		);
	});

	async function foundPage(
		shell: Shell,
		who: FormIdentity,
		fields: Fields,
		visit: FoundVisit,
		options: { error?: string; from?: Date } = {},
	): Promise<SafeHtml> {
		const from = options.from ?? pageStart(ctx, textOf(fields, "from"));
		const slots = await slotPage(ctx, undefined, from);
		const agreed = ctx.visitors.readBack(who.visitor, [
			"cancel",
			visit.id,
			visit.starts_at.toISOString(),
		]);
		return page(shell, {
			title: "Your visit",
			path: "/visit",
			personal: true,
			body: html`<section><h1>Your visit</h1><p class="lede">${labelOf(visit)}.</p></section>
${options.error === undefined ? "" : errorSummary({ starts_at: options.error })}
${
	slots === null || slots.slots.length === 0
		? ""
		: html`<section><div class="dimension"><h2>Move it</h2></div>
<form method="post" action="/visit">${hiddenFields(ctx.visitors, FORM, who)}${carried(fields, ["visit_number"])}${provedField(ctx, who, textOf(fields, "visit_number"))}
${slotChoices(slots, "", undefined, null)}
<p class="actions"><button type="submit" name="step" value="check_move">Move to this time</button>${slots.next_from === null ? "" : html`<button type="submit" class="plain" name="step" value="find" formnovalidate>Show later times</button><input type="hidden" name="from" value="${String(slots.next_from)}">`}</p></form></section>`
}
<section><div class="dimension"><h2>Cancel it</h2></div>
<form method="post" action="/visit">${hiddenFields(ctx.visitors, FORM, who)}${carried(fields, ["visit_number"])}${provedField(ctx, who, textOf(fields, "visit_number"))}
<input type="hidden" name="agreed" value="${agreed}">
<div class="readback"><p>Cancel the visit on <b>${labelOf(visit)}</b>? The time is given to somebody else.</p></div>
<p><button type="submit" name="step" value="cancel">Yes, cancel this visit</button></p></form></section>`,
		});
	}

	const donePage = (shell: Shell, title: string, words: string) =>
		page(shell, {
			title,
			path: "",
			personal: true,
			body: html`<section><h1>${title}</h1><p class="lede">${words}</p><p class="actions"><a class="btn" href="/">Back to the start</a></p></section>`,
		});

	app.post("/visit", async (request, reply): Promise<FastifyReply> => {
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
		const { fields } = form;
		const step = textOf(fields, "step");
		const admitted = admit(
			{ visitors: ctx.visitors, limiter: ctx.limiter, uuid },
			request,
			reply,
			FORM,
			fields,
			step === "message" ? "submission" : "attempt",
			{
				quick: step !== "message",
				...(step === "message" ? { key: messageKey } : {}),
			},
		);
		const { who } = admitted;
		if (!admitted.ok)
			return send(
				reply,
				startPage(ctx, shell, who, fields, { words: admitted.words }),
				admitted.status,
			);

		if (step === "message") {
			const contact = readContact(fields, services.config, {
				phone: false,
				email: false,
			});
			const errors: Record<string, string> = { ...contact.errors };
			const message = textOf(fields, "message");
			if (message === "") errors.message = "Say what should change.";
			if (message.length > 1000)
				errors.message = "Keep it under 1000 characters.";
			if (Object.keys(errors).length > 0)
				return send(reply, startPage(ctx, shell, who, fields, { errors }), 422);
			const key = messageKey(who);
			ctx.limiter.countOnce("submission", request.ip, key);
			await askToChangeVisit(services, {
				...contact.details,
				submission_key: key,
				message:
					contact.extension === null
						? message
						: `${message}\nPhone extension ${contact.extension}.`,
			});
			return send(
				reply,
				donePage(
					shell,
					"We have your message",
					"The team will get back to you. Nothing has been changed yet.",
				),
			);
		}

		// A first lookup is counted before it is made, right or wrong. Every later step proves the
		// number again, and there a wrong one is counted: no step is a way round the limit.
		// A page of a visit carries the word that its number already matched: choosing another time is
		// not a new try, and the last allowed try can still be finished.
		const number = textOf(fields, "visit_number");
		const proved = ctx.visitors.agreesTo(
			who.visitor,
			["found", number],
			fields.get("proved"),
		);
		const isLookup =
			step === "find" && textOf(fields, "from") === "" && !proved;
		// The same cancel pressed twice is done, not a wrong number.
		const agreed = fields.get("agreed") ?? "";
		const again = visitorId(who.visitor, `cancelled ${agreed}`);
		if (step === "cancel" && ctx.limiter.isRepeat(again))
			return send(
				reply,
				donePage(
					shell,
					"Your visit is cancelled",
					"That visit is already cancelled. There is nothing more to do.",
				),
			);
		if (!proved && ctx.limiter.isOver("visit_number", request.ip))
			return send(
				reply,
				startPage(ctx, shell, who, new Map(), { words: TOO_MANY }),
				429,
			);
		if (isLookup) ctx.limiter.count("visit_number", request.ip);
		const change = {
			visitor_key: visitorId(who.visitor, "visit"),
			visit_number: number,
		};
		const noMatch = () => {
			if (!isLookup) ctx.limiter.count("visit_number", request.ip);
			return send(
				reply,
				startPage(ctx, shell, who, new Map(), { words: NO_MATCH }),
				404,
			);
		};
		const found = await findVisit(services, change);
		if (!found.ok) return noMatch();
		const visit = found.value;

		if (step === "cancel") {
			const said = ["cancel", visit.id, visit.starts_at.toISOString()];
			if (!ctx.visitors.agreesTo(who.visitor, said, fields.get("agreed")))
				return send(reply, await foundPage(shell, who, fields, visit));
			const done = await cancelVisit(services, change);
			if (!done.ok) return noMatch();
			ctx.limiter.remember(again);
			return send(
				reply,
				donePage(
					shell,
					"Your visit is cancelled",
					`The visit on ${labelOf(visit)} is cancelled.`,
				),
			);
		}

		if (step === "check_move" || step === "move") {
			const given = new Date(textOf(fields, "starts_at"));
			// The same move pressed twice, or the time it already has.
			if (given.getTime() === visit.starts_at.getTime())
				return send(
					reply,
					donePage(
						shell,
						step === "move" ? "Your visit is moved" : "Your visit",
						`It is already on ${labelOf(visit)}. There is nothing more to do, and your visit number stays the same.`,
					),
				);
			const slot = Number.isNaN(given.getTime())
				? undefined
				: await checkSlot(services, given, visit.id);
			if (slot === undefined || !slot.ok)
				return send(
					reply,
					await foundPage(shell, who, fields, visit, {
						error: "That time is not open. Choose another.",
					}),
					409,
				);
			const said = [
				"move",
				visit.id,
				visit.starts_at.toISOString(),
				slot.value.starts_at.toISOString(),
			];
			if (
				step === "move" &&
				ctx.visitors.agreesTo(who.visitor, said, fields.get("agreed"))
			) {
				const moved = await moveVisit(services, {
					...change,
					new_starts_at: slot.value.starts_at,
				});
				if (moved.ok)
					return send(
						reply,
						donePage(
							shell,
							"Your visit is moved",
							`It is now on ${moved.value.label}. Your visit number stays the same.`,
						),
					);
				if (moved.error.code === "not_matched") return noMatch();
				return send(
					reply,
					await foundPage(shell, who, fields, visit, {
						error: "That time is no longer open. Nothing was changed.",
					}),
					409,
				);
			}
			return send(
				reply,
				page(shell, {
					title: "Is this right?",
					path: "/visit",
					personal: true,
					body: html`<section><h1>Is this right?</h1><p>Nothing is changed yet.</p></section>
<div class="readback"><dl><dt>From</dt><dd>${labelOf(visit)}</dd><dt>To</dt><dd>${labelOf(slot.value)}</dd></dl></div>
<form method="post" action="/visit">${hiddenFields(ctx.visitors, FORM, who)}${carried(fields, ["visit_number", "starts_at"])}
${provedField(ctx, who, number)}
<input type="hidden" name="agreed" value="${ctx.visitors.readBack(who.visitor, said)}">
<p class="actions"><button type="submit" name="step" value="move">Yes, move it</button><button type="submit" class="plain" name="step" value="find">Choose another time</button></p></form>`,
				}),
			);
		}
		return send(reply, await foundPage(shell, who, fields, visit));
	});
}
