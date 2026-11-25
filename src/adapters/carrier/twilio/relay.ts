import { z } from "zod";
import type { RelayInbound } from "../port.js";

/*
 * ConversationRelay's socket messages, as
 * https://www.twilio.com/docs/voice/conversationrelay/websocket-messages documented them on
 * 2026-11-24. Fields this server does not use are not read; new fields are allowed.
 */

export const MAX_PROMPT_CHARS = 4000;
const id = z.string().min(1).max(64);

const inbound = z.discriminatedUnion("type", [
	z.looseObject({
		type: z.literal("setup"),
		sessionId: id,
		accountSid: id,
		callSid: id,
		customParameters: z.record(z.string(), z.string()).optional(),
	}),
	z.looseObject({
		type: z.literal("prompt"),
		voicePrompt: z.string().max(MAX_PROMPT_CHARS),
		last: z.boolean(),
	}),
	z.looseObject({
		type: z.literal("interrupt"),
		utteranceUntilInterrupt: z.string().max(16_000),
	}),
	z.looseObject({
		type: z.literal("dtmf"),
		digit: z.string().regex(/^[0-9*#]$/),
	}),
	z.looseObject({ type: z.literal("error") }),
]);
const KNOWN = new Set(["setup", "prompt", "interrupt", "dtmf", "error"]);

export function parseRelay(text: string): RelayInbound | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const type = (value as { type?: unknown }).type;
	if (typeof type !== "string") return undefined;
	if (!KNOWN.has(type)) return { type: "other" };
	const parsed = inbound.safeParse(value);
	if (!parsed.success) return undefined;
	const message = parsed.data;
	switch (message.type) {
		case "setup":
			return {
				type: "setup",
				session_id: message.sessionId,
				account_id: message.accountSid,
				carrier_call_id: message.callSid,
				ticket: message.customParameters?.ticket ?? null,
			};
		case "prompt":
			return {
				type: "prompt",
				text: message.voicePrompt,
				last: message.last,
			};
		case "interrupt":
			return { type: "interrupt", heard: message.utteranceUntilInterrupt };
		case "dtmf":
			return { type: "dtmf", digit: message.digit };
		case "error":
			// The description is the vendor's free text: not kept.
			return { type: "error" };
	}
}

export const sayToken = (token: string, last: boolean): string =>
	JSON.stringify({ type: "text", token, last });

export const endSession = (data: string): string =>
	JSON.stringify({ type: "end", handoffData: data });
