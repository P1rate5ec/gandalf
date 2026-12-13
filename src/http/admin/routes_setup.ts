import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { OnboardPort } from "../../services/onboarding/port.js";
import type { PageContext } from "./pages.js";
import { SETUP_PATH, type SetupPageView, setupPage } from "./view_setup.js";

/*
 * Home > Setup (D-164), behind the inspection login; a write needs this server's own Origin
 * (app.ts). Reading a website, and each Accept or Reject, go through the onboard port: these pages
 * import none of the owner's side and write no file themselves.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const readForm = z.object({ address: z.string().trim().min(3).max(300) });
const acceptForm = z.object({
	path: z.string().min(3).max(120),
	value_json: z.string().min(1).max(4000),
});

export function registerSetupRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	onboard: OnboardPort | undefined,
): void {
	const show = async (
		reply: FastifyReply,
		notice?: SetupPageView["notice"],
		status = 200,
	) => {
		const view: SetupPageView =
			onboard === undefined
				? { here: false, reads_websites: false, notice }
				: {
						here: true,
						reads_websites: onboard.reads_websites,
						setup: await onboard.setup(),
						latest: await onboard.latest(),
						notice,
					};
		return reply
			.code(status)
			.type(HTML_TYPE)
			.send(setupPage(view, ctx.fmt).value);
	};
	const refused = (reply: FastifyReply, words: string) =>
		show(reply, { words, tone: "copper" }, 422);
	const again = (reply: FastifyReply) => reply.redirect(SETUP_PATH, 303);

	app.get(SETUP_PATH, (_request, reply) => show(reply));

	app.post(`${SETUP_PATH}/import`, async (request, reply) => {
		if (onboard === undefined)
			return refused(reply, "Setup cannot be reached from these pages.");
		const form = readForm.safeParse(request.body);
		if (!form.success)
			return refused(
				reply,
				"Type your website's address, such as https://www.example.com.",
			);
		const done = await onboard.read(form.data.address);
		return done.ok ? again(reply) : refused(reply, done.words);
	});
	app.post<{ Params: { id: string } }>(
		`${SETUP_PATH}/facts/:id/accept`,
		async (request, reply) => {
			if (onboard === undefined)
				return refused(reply, "Setup cannot be reached from these pages.");
			const form = acceptForm.safeParse(request.body);
			if (!form.success)
				return refused(reply, "That fact was not sent as shown. Look again.");
			const done = await onboard.accept(
				request.params.id,
				form.data.path,
				form.data.value_json,
			);
			return done.ok
				? show(reply, { words: done.note, tone: "neutral" })
				: refused(reply, done.words);
		},
	);
	app.post<{ Params: { id: string } }>(
		`${SETUP_PATH}/facts/:id/reject`,
		async (request, reply) => {
			if (onboard === undefined)
				return refused(reply, "Setup cannot be reached from these pages.");
			const done = await onboard.reject(request.params.id);
			return done.ok
				? show(reply, { words: done.note, tone: "neutral" })
				: refused(reply, done.words);
		},
	);
}
