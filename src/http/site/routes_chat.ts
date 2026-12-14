import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type SiteContext, send } from "./context.js";
import { html } from "./html.js";
import { contactLines, page } from "./layout.js";
import { visitorId } from "./visitor.js";

/*
 * The web chat: a small client of the brain's text channel. The browser talks to this server and
 * never to the brain. The brain's token for the site stays here, and so does the conversation
 * id: it is derived from the visitor's secret cookie, so nobody can name or guess another's. The
 * text route answers whole messages (it does not stream), so this one does too.
 */

export interface ChatDeps {
	readonly brain_url: string;
	/** BRAIN_SITE_TOKEN: the brain lets it do web chat and nothing else. */
	readonly token: string;
	readonly fetch_impl?: typeof fetch;
	readonly timeout_ms?: number;
}

const FORM = "chat";
const MAX_TEXT = 2000;
const TIMEOUT_MS = 90_000;

const messageBody = z.strictObject({
	token: z.string().max(200),
	message_id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
	text: z.string().trim().min(1).max(MAX_TEXT),
	/** The last reply the page has put on screen (the brain compares it). */
	in_reply_to: z.string().max(64).nullable(),
});

const updatesBody = z.strictObject({ token: z.string().max(200) });

const answer = z.object({
	turn_id: z.string().nullable(),
	replies: z.array(z.string()),
	ended: z.boolean(),
});

const BUSY =
	"The assistant is busy right now. Please use the request form, or try again in a few minutes.";
const DOWN =
	"The assistant cannot answer right now. Nothing you wrote was lost here, but it was not received: please use the request form, or press Send to try again.";
const SLOW_DOWN =
	"That is a lot of messages. Please wait a few minutes, or use the request form.";

export function registerChatRoutes(
	app: FastifyInstance,
	ctx: SiteContext,
	chat: ChatDeps,
): void {
	const fetchImpl = chat.fetch_impl ?? fetch;
	const { config } = ctx.services;

	app.get("/chat", async (_request, reply) => {
		const lines = contactLines(ctx.facts);
		return send(
			reply,
			page(await ctx.shell(), {
				title: "Chat",
				path: "/chat",
				no_chat_button: true,
				body: html`<section><h1>Ask a question</h1>
<p class="lede">${config.disclosure.ai_disclosure_text}</p>
<p>It can answer questions about the business, take a request and book a visit. Please do not write card numbers. What you write is kept as a transcript. See <a href="/privacy">Privacy</a>.</p></section>
<section class="chat page" data-chat aria-label="Chat with the automated assistant"><noscript><p class="notice">The chat needs JavaScript. You can <a href="/estimate">send a request</a> without it.${lines.map((line) => html` ${line}`)}</p></noscript></section>`,
			}),
		);
	});

	app.post("/chat/open", async (request, reply) => {
		if (ctx.limiter.isOver("chat_open", request.ip))
			return reply.code(429).send({ words: SLOW_DOWN });
		ctx.limiter.count("chat_open", request.ip);
		const visitor = ctx.visitors.ensure(request, reply);
		return {
			token: ctx.visitors.formToken(visitor, FORM),
			disclosure: config.disclosure.ai_disclosure_text,
		};
	});

	// D-165: what someone from the team wrote into this visitor's chat since the last message.
	app.post("/chat/updates", async (request, reply) => {
		const body = updatesBody.safeParse(request.body);
		const visitor = ctx.visitors.of(request);
		if (
			!body.success ||
			visitor === undefined ||
			ctx.visitors.checkForm(visitor, FORM, body.data.token) === "not_ours"
		)
			return reply.code(403).send({ code: "reopen" });
		if (ctx.limiter.isOver("chat_update", request.ip))
			return reply.code(429).send({ words: SLOW_DOWN });
		ctx.limiter.count("chat_update", request.ip);
		try {
			const res = await fetchImpl(`${chat.brain_url}/v1/text/updates`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${chat.token}`,
				},
				body: JSON.stringify({
					channel: "web_chat",
					conversation_id: visitorId(visitor, "chat"),
				}),
				signal: AbortSignal.timeout(chat.timeout_ms ?? TIMEOUT_MS),
				redirect: "error",
			});
			const parsed = answer.safeParse(await res.json());
			if (res.status !== 200 || !parsed.success)
				return reply.code(502).send({ words: DOWN });
			return {
				turn_id: parsed.data.turn_id,
				replies: parsed.data.replies,
				ended: parsed.data.ended,
			};
		} catch {
			return reply.code(502).send({ words: DOWN });
		}
	});

	app.post("/chat/messages", async (request, reply) => {
		const body = messageBody.safeParse(request.body);
		if (!body.success)
			return reply.code(400).send({
				words: `Please write a message of up to ${MAX_TEXT} characters.`,
			});
		const visitor = ctx.visitors.of(request);
		// Any age of token will do (a chat may stay open), but it must be this visitor's.
		const check =
			visitor === undefined
				? "not_ours"
				: ctx.visitors.checkForm(visitor, FORM, body.data.token);
		if (visitor === undefined || check === "not_ours")
			return reply.code(403).send({
				code: "reopen",
				words: "Your browser started over. Press Send to try again.",
			});
		if (ctx.limiter.isOver("chat_message", request.ip))
			return reply.code(429).send({ words: SLOW_DOWN });
		ctx.limiter.count("chat_message", request.ip);
		const { message_id, text, in_reply_to } = body.data;
		let status: number;
		let received: unknown;
		try {
			const res = await fetchImpl(`${chat.brain_url}/v1/text/messages`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${chat.token}`,
				},
				body: JSON.stringify({
					channel: "web_chat",
					conversation_id: visitorId(visitor, "chat"),
					message_id,
					text,
					in_reply_to,
				}),
				signal: AbortSignal.timeout(chat.timeout_ms ?? TIMEOUT_MS),
				redirect: "error",
			});
			status = res.status;
			received = await res.json();
		} catch (error) {
			ctx.logger?.warn(
				{
					event: "site_chat_unreachable",
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"the brain did not answer the chat",
			);
			return reply.code(502).send({ words: DOWN });
		}
		if (status === 429) return reply.code(429).send({ words: BUSY });
		const parsed = answer.safeParse(received);
		if (status !== 200 || !parsed.success)
			return reply.code(502).send({ words: DOWN });
		// The call's own id stays inside.
		return {
			turn_id: parsed.data.turn_id,
			replies: parsed.data.replies,
			ended: parsed.data.ended,
		};
	});
}
