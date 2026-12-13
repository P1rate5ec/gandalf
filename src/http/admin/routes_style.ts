import type { FastifyInstance, FastifyReply } from "fastify";
import { redactCardNumbers } from "../../domain/safety/index.js";
import type { StylePort } from "../../services/style_port.js";
import type { PageContext } from "./pages.js";
import { STYLE_PATH, type StylePageView, stylePage } from "./view_style.js";

/*
 * Settings > Your writing style (D-155), behind the inspection login; a write needs this server's
 * own Origin (app.ts). The form's boxes become the owner's settings: empty is "learned", "none" is
 * none. What the style port refuses is shown on the page again, with nothing kept.
 */

const HTML_TYPE = "text/html; charset=utf-8";
type Form = Readonly<Record<string, string | undefined>>;

const formOf = (body: unknown): Form =>
	body !== null && typeof body === "object" ? (body as Form) : {};

/** The form as settings: a box left empty is not set. */
export function overridesFromForm(form: Form): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const textOrNone = (name: string) => {
		const value = (form[name] ?? "").trim();
		if (value === "") return;
		out[name] = value.toLowerCase() === "none" ? null : value;
	};
	textOrNone("greeting");
	textOrNone("sign_off");
	for (const name of ["formality", "length", "emoji"]) {
		const value = (form[name] ?? "").trim();
		if (value !== "") out[name] = value;
	}
	for (const name of ["phrases", "avoid"]) {
		const value = (form[name] ?? "").trim();
		if (value === "") continue;
		out[name] = value
			.split(",")
			.map((part) => part.trim())
			.filter((part) => part !== "");
	}
	return out;
}

export function registerStyleRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	style: StylePort | undefined,
): void {
	const show = async (
		reply: FastifyReply,
		view: Omit<StylePageView, "seen">,
		status = 200,
	) =>
		reply
			.code(status)
			.type(HTML_TYPE)
			.send(stylePage({ ...view, seen: await style?.read() }, ctx.fmt).value);
	const again = (reply: FastifyReply) => reply.redirect(STYLE_PATH, 303);
	const refused = (reply: FastifyReply, words: string) =>
		show(reply, { notice: { words, tone: "copper" } }, 422);

	app.get(STYLE_PATH, (_request, reply) => show(reply, {}));
	if (style === undefined) return;

	app.post(`${STYLE_PATH}/switch`, async (request, reply) => {
		const on = formOf(request.body).on;
		if (on !== "0" && on !== "1") return refused(reply, "Choose on or off.");
		await style.switch(on === "1");
		return again(reply);
	});
	app.post(`${STYLE_PATH}/save`, async (request, reply) => {
		const saved = await style.save(overridesFromForm(formOf(request.body)));
		return "refused" in saved ? refused(reply, saved.refused) : again(reply);
	});
	app.post(`${STYLE_PATH}/reset`, async (request, reply) => {
		if (formOf(request.body).confirm !== "yes")
			return refused(reply, "Tick the box to forget your style.");
		await style.reset();
		return again(reply);
	});
	app.post(`${STYLE_PATH}/sample`, async (request, reply) => {
		const added = await style.sample(formOf(request.body).text ?? "");
		return "refused" in added ? refused(reply, added.refused) : again(reply);
	});
	app.post(`${STYLE_PATH}/preview`, async (request, reply) => {
		const form = formOf(request.body);
		const text = (form.text ?? "").replace(/\r\n?/g, "\n").trim();
		if (text === "" || text.length > 2000)
			return refused(reply, "Write 1 to 2000 characters to try it on.");
		if (redactCardNumbers(text).redactions > 0)
			return refused(reply, "A card number is never written here.");
		const channel = form.channel === "email" ? "email" : "sms";
		return show(reply, {
			tried: await style.preview(text, channel),
			tried_text: text,
		});
	});
}
