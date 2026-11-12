/**
 * No real message sending exists in this phase (CLAUDE.md invariant 8: nothing
 * reaches a real customer without Bobby). This sender refuses every message.
 */
import { err } from "../../domain/shared/result.js";
import type { MessageSender } from "./port.js";

export class DisabledMessageSender implements MessageSender {
	send: MessageSender["send"] = async () =>
		err({
			code: "not_configured",
			message: "message sending is not configured",
		});
}
