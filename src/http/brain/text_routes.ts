import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { callerIdOrNull } from "../../services/caller_id.js";
import { BrainHttpError } from "./errors.js";
import { MAX_SPEECH_CHARS, parseBody } from "./schemas.js";
import {
	TextConversations,
	type TextConversationsDeps,
} from "./text_conversations.js";

/**
 * POST /v1/text/messages: one typed message of a text conversation (sms or web chat), behind the
 * same bearer token as every other route. No provider is connected; a transport that carries real
 * texts calls this and sends what `replies` holds. Answer:
 * {call_id, turn_id, replies, ended, stopped}. The transport names the last reply it delivered as
 * `in_reply_to` (see text_conversations.ts); without it a read-back cannot be agreed to.
 */
const textMessageBody = z.strictObject({
	channel: z.enum(["sms", "web_chat"]),
	conversation_id: z.string().min(1).max(128),
	message_id: z.string().min(1).max(128),
	from_e164: z.string().max(256).nullable().optional(),
	text: z.string().trim().min(1).max(MAX_SPEECH_CHARS),
	in_reply_to: z.string().max(64).nullable().optional(),
});

export const TEXT_MESSAGES_PATH = "/v1/text/messages";
/** D-165: what the owner said into a web chat since the visitor's last message. */
export const TEXT_UPDATES_PATH = "/v1/text/updates";

const textUpdatesBody = z.strictObject({
	channel: z.literal("web_chat"),
	conversation_id: z.string().min(1).max(128),
});

export function registerTextRoutes(
	app: FastifyInstance,
	deps: TextConversationsDeps,
	/** A request let in by the website's own token (app.ts): web chat only. */
	isFromSite: (request: FastifyRequest) => boolean = () => false,
): TextConversations {
	const conversations = new TextConversations(deps);
	app.post(TEXT_MESSAGES_PATH, async (request) => {
		const body = parseBody(textMessageBody, request.body);
		if (isFromSite(request) && body.channel !== "web_chat")
			throw new BrainHttpError(403, "web_chat_only");
		deps.calls(); // 503 before anything is read when no model is configured
		const from_e164 = callerIdOrNull(body.from_e164);
		// An opt-out is kept by number: an sms needs one. A web visitor's number is only a claim.
		const claimed = (body.from_e164 ?? null) !== null;
		if (body.channel === "sms" ? from_e164 === null : claimed)
			throw new BrainHttpError(400, "invalid_request", {
				issues: [{ path: "from_e164", code: "custom" }],
			});
		return conversations.handle({
			channel: body.channel,
			conversation_id: body.conversation_id,
			message_id: body.message_id,
			from_e164,
			text: body.text,
			in_reply_to: body.in_reply_to ?? null,
		});
	});
	// D-165: a web chat's poll for the owner's word: {turn_id, replies, ended}; nothing is made.
	app.post(TEXT_UPDATES_PATH, async (request) => {
		const body = parseBody(textUpdatesBody, request.body);
		deps.calls(); // 503 before anything is read when no model is configured (as for messages)
		return conversations.updates(body.channel, body.conversation_id);
	});
	return conversations;
}
