import type { ServiceDeps } from "../services/deps.js";
import type { MessagePort } from "../services/office/approvals_types.js";
import {
	approveOutboundMessage,
	changeWaitingWords,
	dropOutboundMessage,
	listWaitingMessages,
} from "../services/owner/outbound_approval.js";

/** Who answers on the record pages: set here, never taken from a form. */
const BY = "owner";

/**
 * The owner's own service of the messages that wait, for the record pages: they import none of it.
 * Only the one login that Bobby makes opens those pages.
 */
export const messagePort = (services: ServiceDeps): MessagePort => ({
	list: () => listWaitingMessages(services),
	approve: ({ message_id, content_sha256, document, flags_seen }) =>
		approveOutboundMessage(services, {
			message_id,
			content_sha256,
			document,
			flags_seen,
			by: BY,
		}),
	drop: ({ message_id, content_sha256, document }) =>
		dropOutboundMessage(services, {
			message_id,
			content_sha256,
			document,
			by: BY,
		}),
	change: ({ message_id, content_sha256, body }) =>
		changeWaitingWords(services, { message_id, content_sha256, body, by: BY }),
});
