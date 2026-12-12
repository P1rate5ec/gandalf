import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
	type AppointmentType,
	formatSlotForSpeech,
	OWNER_APPOINTMENT,
} from "../../domain/scheduling/index.js";
import { checkSlot, schedulingRules } from "../../services/booking.js";
import {
	bookVisit,
	requestVisit,
	type VisitFiled,
} from "../../services/website/bookings.js";
import { type SiteContext, send } from "./context.js";
import { phoneWords } from "./facts.js";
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
	textOf,
} from "./forms.js";
import { html, type SafeHtml } from "./html.js";
import { page, type Shell } from "./layout.js";
import { messagePage } from "./pages.js";
import { pageStart, slotChoices, slotPage } from "./slots.js";
import { visitorId } from "./visitor.js";

/*
 * Booking a visit: the form with real openings, then a page that reads everything back, then one
 * press to confirm. The confirm carries the values and a keyed word that this visitor was shown
 * exactly them; the server checks the form, the opening and the word again before it books.
 * Where the rules offer no times the same form becomes a request to the team.
 */

const FORM = "booking";
const CARRIED = [
	"type",
	"starts_at",
	"preferred",
	"purpose",
	"address",
	"full_name",
	"phone",
	"email",
	"reply_by",
	"link",
] as const;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface Kind {
	readonly type: AppointmentType | undefined;
	/** The visitor chooses a real time; otherwise the form is a request. */
	readonly times: boolean;
	readonly needs_address: boolean;
	readonly label: string;
}

function kindsOf(ctx: SiteContext): Kind[] {
	const { config } = ctx.services;
	if (ctx.facts.visit_types.length === 0)
		return [
			{
				type: undefined,
				times: schedulingRules(config).ok,
				needs_address: true,
				label: "Visit",
			},
		];
	return ctx.facts.visit_types.map(({ type }) => ({
		type,
		times: schedulingRules(config, type).ok,
		needs_address: type === "estimate_visit" || type === "delivery_slot",
		label: OWNER_APPOINTMENT[type],
	}));
}

/** The kind asked for; the only one when there is one; undefined while it is to be chosen. */
function kindOf(ctx: SiteContext, given: unknown): Kind | undefined {
	const kinds = kindsOf(ctx);
	return (
		kinds.find((k) => k.type === given) ??
		(kinds.length === 1 ? kinds[0] : undefined)
	);
}

function choosePage(
	shell: Shell,
	kinds: readonly Kind[],
	link: string,
): SafeHtml {
	const query = link === "" ? "" : `&link=${link}`;
	return page(shell, {
		title: "Book a visit",
		path: "/book",
		body: html`<section><h1>What would you like to book?</h1></section>
<ul class="rows">${kinds.map(
			(kind) =>
				html`<li><h3><a href="/book?type=${kind.type ?? ""}${query}">${kind.label}</a></h3><p>${kind.times ? "Choose an open time." : "Tell us when suits you and the team will agree a time."}</p></li>`,
		)}</ul>`,
	});
}

async function formPage(
	ctx: SiteContext,
	shell: Shell,
	kind: Kind,
	who: FormIdentity,
	fields: Fields,
	options: {
		errors?: Errors;
		words?: string | undefined;
		from?: Date;
	} = {},
): Promise<SafeHtml> {
	const errors = options.errors ?? {};
	const from = options.from ?? pageStart(ctx, undefined);
	const slots = kind.times ? await slotPage(ctx, kind.type, from) : null;
	const isDraft = ctx.facts.visit_types.some(
		(v) => v.type === kind.type && v.mode === "draft",
	);
	const link = textOf(fields, "link");
	const later = `/book?type=${kind.type ?? ""}${link === "" ? "" : `&link=${link}`}&from=`;
	const bad = options.words !== undefined || Object.keys(errors).length > 0;
	return page(shell, {
		title: `${bad ? "Please check: " : ""}${kind.times ? "Book a visit" : "Ask for a visit"}`,
		path: "/book",
		// Opened by a link of somebody's own: for no index.
		...(link === "" ? {} : { personal: true }),
		// The one generic kind reads as the page's own title; a named kind is the heading itself.
		body: html`<section><h1>${kind.type === undefined ? (kind.times ? "Book a visit" : "Ask for a visit") : kind.label}</h1>
${isDraft ? html`<p class="lede">Choose a time. The team confirms it before it is set.</p>` : kind.times ? html`<p class="lede">Choose a time, check the details on the next page, and confirm.</p>` : html`<p class="lede">Tell us when suits you. The team will agree a time with you.</p>`}</section>
${errorSummary(errors, options.words)}
<form method="post" action="/book">
${hiddenFields(ctx.visitors, FORM, who)}
${carried(fields, ["link"])}<input type="hidden" name="type" value="${kind.type ?? ""}">
${slots === null ? input({ name: "preferred", label: "When suits you?", hint: "Days and times of day.", required: true, max: 300 }, fields, errors) : slotChoices(slots, textOf(fields, "starts_at"), errors.starts_at, later)}
<fieldset><legend>The visit</legend>
${input({ name: "purpose", label: "What is it for?", hint: "Please do not write card numbers here.", required: true, max: 250 }, fields, errors)}
${kind.needs_address ? input({ name: "address", label: "Address of the visit", autocomplete: "street-address", required: true, max: 300 }, fields, errors) : ""}
</fieldset>
<fieldset><legend>How to reach you</legend>
${contactInputs(fields, errors)}
${replyChoice(fields, errors)}
</fieldset>
<p class="muted">See <a href="/privacy">Privacy</a>.</p>
<p><button type="submit">Check the details</button></p>
</form>`,
	});
}

function readBooking(ctx: SiteContext, kind: Kind, fields: Fields) {
	const contact = readContact(fields, ctx.services.config, {
		phone: kind.times,
		email: kind.times,
	});
	const errors: Record<string, string> = { ...contact.errors };
	const need = (name: string, max: number, words: string) => {
		const value = textOf(fields, name);
		if (value === "") errors[name] = words;
		else if (value.length > max)
			errors[name] = `Keep it under ${max} characters.`;
		return value;
	};
	const purpose = need("purpose", 250, "Say what the visit is for.");
	const address = kind.needs_address
		? need("address", 300, "Enter the address of the visit.")
		: undefined;
	const preferred = kind.times
		? ""
		: need("preferred", 300, "Say when suits you.");
	const given = textOf(fields, "starts_at");
	const starts_at =
		kind.times && ISO.test(given) && !Number.isNaN(Date.parse(given))
			? new Date(given)
			: undefined;
	if (kind.times && starts_at === undefined)
		errors.starts_at = "Choose a time.";
	return {
		errors,
		starts_at,
		preferred,
		details: contact.details,
		reply_by: contact.reply_by,
		purpose:
			contact.extension === null
				? purpose
				: `${purpose} (phone extension ${contact.extension})`,
		address,
	};
}
type Read = ReturnType<typeof readBooking>;

function readBackPage(
	ctx: SiteContext,
	shell: Shell,
	kind: Kind,
	who: FormIdentity,
	fields: Fields,
	read: Read,
	label: string | null,
): SafeHtml {
	const { details } = read;
	const phone =
		details.phone === undefined
			? undefined
			: "e164" in details.phone
				? phoneWords(details.phone.e164)
				: details.phone.raw;
	const line = (name: string, value: string | undefined) =>
		value === undefined || value === ""
			? ""
			: html`<dt>${name}</dt><dd>${value}</dd>`;
	return page(shell, {
		title: "Is this right?",
		path: "/book",
		personal: true,
		body: html`<section><h1>Is this right?</h1>
<p>${kind.times ? "Nothing is booked yet." : "Nothing is sent yet."}</p></section>
<div class="readback"><dl>
${line("What", kind.label)}${line("When", label ?? read.preferred)}${line("For", read.purpose)}${line("Where", read.address)}${line("Name", details.full_name)}${line("Phone", phone)}${line("Email", details.email)}
</dl></div>
<form method="post" action="/book">
${hiddenFields(ctx.visitors, FORM, who)}${carried(fields, CARRIED)}
<input type="hidden" name="agreed" value="${ctx.visitors.readBack(who.visitor, valuesOf(who, fields))}">
<p class="actions"><button type="submit" name="step" value="confirm">${kind.times ? "Yes, book it" : "Yes, send it"}</button><button type="submit" class="plain" name="step" value="edit" formnovalidate>Change something</button></p>
</form>`,
	});
}

const valuesOf = (who: FormIdentity, fields: Fields): string[] => [
	who.submission,
	...CARRIED.map((name) => textOf(fields, name)),
];

const formKey = (who: FormIdentity): string =>
	visitorId(who.visitor, `booking ${who.submission}`);

function donePage(ctx: SiteContext, shell: Shell, out: VisitFiled): SafeHtml {
	const booked = out.status === "booked";
	return page(shell, {
		title: booked ? "Visit booked" : "Request received",
		path: "",
		personal: true,
		body: html`<section><h1>${booked ? "Your visit is booked" : "We have your request"}</h1>
${out.urgent ? html`<div class="notice bad" role="alert"><p>${ctx.services.config.emergency.script_text}</p></div>` : ""}
${out.label === null ? "" : html`<p class="lede">${out.label}.</p>`}
${booked ? "" : html`<p class="lede">The team confirms the time with you. Nothing is booked until then.</p>`}
${out.visit_number === null ? "" : html`<p>Your visit number. Keep it: with it you can <a href="/visit">move or cancel the visit</a>.</p><p class="number">${out.visit_number.slice(0, 4)} ${out.visit_number.slice(4)}</p>`}
<p class="actions"><a class="btn" href="/">Back to the start</a></p></section>`,
	});
}

export function registerBookingRoutes(
	app: FastifyInstance,
	ctx: SiteContext,
): void {
	const { services } = ctx;
	const uuid = () => services.ids.uuid();
	const linkOf = (token: string) =>
		services.booking_links?.read(token, services.clock.now());

	async function open(
		request: FastifyRequest,
		reply: FastifyReply,
		given: { type?: unknown; from?: unknown; link: string },
	) {
		const shell = await ctx.shell();
		const kind = kindOf(ctx, given.type);
		if (kind === undefined)
			return send(reply, choosePage(shell, kindsOf(ctx), given.link));
		const visitor = ctx.visitors.ensure(request, reply);
		return send(
			reply,
			await formPage(
				ctx,
				shell,
				kind,
				{ visitor, submission: uuid() },
				new Map([["link", given.link]]),
				{ from: pageStart(ctx, given.from) },
			),
		);
	}

	app.get<{ Querystring: Record<string, unknown> }>(
		"/book",
		async (request, reply) => {
			const { type, from, link } = request.query;
			const token = typeof link === "string" ? link : "";
			return open(request, reply, {
				type,
				from,
				link: linkOf(token) === undefined ? "" : token,
			});
		},
	);

	app.get<{ Params: { token: string } }>(
		"/b/:token",
		async (request, reply) => {
			const { token } = request.params;
			// No limit on tries: a token is 128 bits of keyed hash, and a limit could shut out the
			// people whose links are good.
			if (linkOf(token) === undefined) {
				return send(
					reply,
					page(await ctx.shell(), {
						title: "This link has ended",
						path: "",
						personal: true,
						body: html`<section><h1>This link has ended</h1><p class="lede">Links we send work for a few days. You can still <a href="/book">book a visit here</a>.</p></section>`,
					}),
					410,
				);
			}
			return open(request, reply, { link: token });
		},
	);

	app.post("/book", async (request, reply) => {
		const shell = await ctx.shell();
		const form = readForm(request);
		const kind =
			form === null ? undefined : kindOf(ctx, textOf(form.fields, "type"));
		if (form === null || kind === undefined)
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
		const isConfirm = step === "confirm";
		const admitted = admit(
			{ visitors: ctx.visitors, limiter: ctx.limiter, uuid },
			request,
			reply,
			FORM,
			fields,
			isConfirm ? "submission" : "attempt",
			{ quick: step !== "", ...(isConfirm ? { key: formKey } : {}) },
		);
		const { who } = admitted;
		const again = async (
			status: number,
			options: { errors?: Errors; words?: string },
		) =>
			send(
				reply,
				await formPage(ctx, shell, kind, who, fields, options),
				status,
			);
		if (!admitted.ok) return again(admitted.status, { words: admitted.words });
		if (step === "edit") return again(200, {});
		const read = readBooking(ctx, kind, fields);
		if (Object.keys(read.errors).length > 0)
			return again(422, { errors: read.errors });
		const agreed =
			isConfirm &&
			ctx.visitors.agreesTo(
				who.visitor,
				valuesOf(who, fields),
				fields.get("agreed"),
			);
		const input = {
			...read.details,
			submission_key: formKey(who),
			reply_by: read.reply_by,
			address: read.address,
			purpose: read.purpose,
			type: kind.type,
			link: linkOf(textOf(fields, "link")),
		};
		const tools = { lexicon: ctx.lexicon };
		if (read.starts_at === undefined) {
			if (!agreed)
				return send(
					reply,
					readBackPage(ctx, shell, kind, who, fields, read, null),
				);
			ctx.limiter.countOnce("submission", request.ip, formKey(who));
			const out = await requestVisit(services, tools, {
				...input,
				preferred: read.preferred,
			});
			return send(reply, donePage(ctx, shell, out));
		}
		if (agreed) {
			ctx.limiter.countOnce("submission", request.ip, formKey(who));
			const out = await bookVisit(services, tools, {
				...input,
				starts_at: read.starts_at,
			});
			if (out.ok) return send(reply, donePage(ctx, shell, out.value));
			return again(409, {
				...(out.error.urgent
					? { words: services.config.emergency.script_text }
					: {}),
				errors: {
					starts_at:
						"That time is no longer open. Nothing was booked: choose another.",
				},
			});
		}
		const slot = await checkSlot(
			services,
			read.starts_at,
			undefined,
			kind.type,
		);
		if (!slot.ok)
			return again(409, {
				errors: { starts_at: "That time is not open. Choose another." },
			});
		const label = formatSlotForSpeech(
			slot.value,
			services.config.locale.timezone ?? "UTC",
			services.clock.now(),
		);
		return send(
			reply,
			readBackPage(ctx, shell, kind, who, fields, read, label),
		);
	});
}
