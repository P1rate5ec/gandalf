import type { FastifyInstance, FastifyReply } from "fastify";
import { SPAM_WORDS, type SpamReason } from "../../domain/spam/index.js";
import {
	type BlockError,
	blockNumberOfCall,
	callSpamView,
	clearCallSpam,
	unblockNumberOfCall,
} from "../../services/owner/blocked_numbers.js";
import { type PhoneContext, send } from "./app.js";

/*
 * Lane leadintake (D-188): from the phone's call screen the owner blocks or unblocks the number a
 * call came from, and says a screened call is not spam. Nothing is deleted; an urgent call is
 * never spam and its number cannot be blocked from it.
 */

/** The spam part of a call's view: why it was screened (code's words), and the block. */
export async function callSpam(
	ctx: PhoneContext,
	call_id: string,
): Promise<
	| {
			reason: SpamReason | null;
			words: string | null;
			blocked: boolean;
			can_block: boolean;
	  }
	| undefined
> {
	const view = await callSpamView(ctx.services, call_id);
	if (view === undefined) return undefined;
	const reason =
		view.spam !== null && view.spam in SPAM_WORDS
			? (view.spam as SpamReason)
			: null;
	return {
		reason,
		words: reason === null ? null : SPAM_WORDS[reason],
		blocked: view.blocked,
		can_block: view.can_block,
	};
}

function refused(reply: FastifyReply, error: BlockError) {
	switch (error.code) {
		case "not_found":
			return send(reply, 404, "not_found", "There is no such call.");
		case "no_number":
			return send(
				reply,
				422,
				"no_number",
				"This call came with no number, so there is nothing to block.",
			);
		case "urgent_call":
			return send(
				reply,
				409,
				"urgent_call",
				"This call was urgent, so its number is not blocked from it.",
			);
	}
}

export function registerSpam(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;
	app.post<{ Params: { id: string } }>(
		"/calls/:id/block",
		async (req, reply) => {
			const done = await blockNumberOfCall(services, req.params.id);
			if (!done.ok) return refused(reply, done.error);
			return {
				blocked: true,
				first: done.value.first,
				spam: await callSpam(ctx, req.params.id),
			};
		},
	);
	app.post<{ Params: { id: string } }>(
		"/calls/:id/unblock",
		async (req, reply) => {
			const done = await unblockNumberOfCall(services, req.params.id);
			if (!done.ok) return refused(reply, done.error);
			return {
				blocked: false,
				first: done.value.first,
				spam: await callSpam(ctx, req.params.id),
			};
		},
	);
	app.post<{ Params: { id: string } }>(
		"/calls/:id/not-spam",
		async (req, reply) => {
			const done = await clearCallSpam(services, req.params.id);
			if (!done.ok)
				return send(reply, 404, "not_found", "There is no such call.");
			return {
				cleared: true,
				first: done.value.first,
				spam: await callSpam(ctx, req.params.id),
			};
		},
	);
}
