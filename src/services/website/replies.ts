import { desc, eq } from "drizzle-orm";
import { consentRecords, messageOptOuts } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";
import { queueMessage } from "../outbox.js";
import type { VisitorDetails } from "./submissions.js";

/*
 * The written reply to a web form: one draft in the outbox (outbound_messages, pending approval),
 * made in the transaction that stores the request. Nothing sends it here. It is not a message of
 * the follow-up engine: that needs an engine consent, and only the owner may write one (E-23).
 * What the visitor asked for by choosing how to be answered is kept like a caller's word on a call
 * (Q-21): for this submission's own contact and channel, so that the approved reply may go. It is
 * no consent to the engine and to nothing but transactional words, and a STOP still wins.
 */

export type ReplyBy = "email" | "sms" | "phone";

export const WEB_REPLY_TEMPLATE = "web_first_reply";
/** The form's question "How should we reply?" with its answers (src/http/site/forms.ts). */
export const WEB_REPLY_WORDING = "web-reply-choice-v1";

async function optedOut(deps: ServiceDeps, address: string): Promise<boolean> {
	const [last] = await deps.db
		.select({ kind: messageOptOuts.kind })
		.from(messageOptOuts)
		.where(eq(messageOptOuts.address, address))
		.orderBy(desc(messageOptOuts.at))
		.limit(1);
	return (
		last?.kind === "stop_keyword" || last?.kind === "owner_console_opt_out"
	);
}

/** The address the visitor asked to be answered at; undefined when that needs no message. */
function replyAddress(
	visitor: VisitorDetails,
	by: ReplyBy,
): string | undefined {
	if (by === "email") return visitor.email;
	if (by === "sms" && visitor.phone !== undefined && "e164" in visitor.phone)
		return visitor.phone.e164;
	return undefined;
}

export async function draftWebReply(
	deps: ServiceDeps,
	input: {
		call_id: string;
		contact_id: string | null;
		visitor: VisitorDetails;
		reply_by: ReplyBy;
		/** A sentence of its own, such as a booking link or the time of a visit. */
		extra?: string | undefined;
	},
): Promise<void> {
	const { reply_by } = input;
	const business = deps.config.business.name;
	const to = replyAddress(input.visitor, reply_by);
	// No name, no message (E-16).
	if (reply_by === "phone" || to === undefined || business === undefined)
		return;
	if (await optedOut(deps, to.toLowerCase())) return;
	await deps.db.insert(consentRecords).values({
		id: deps.ids.uuid(),
		callId: input.call_id,
		contactId: input.contact_id,
		kind: reply_by,
		status: "given",
		wordingVersion: WEB_REPLY_WORDING,
		createdAt: deps.clock.now(),
	});
	await queueMessage(deps, {
		call_id: input.call_id,
		contact_id: input.contact_id,
		channel: reply_by,
		to_address: to,
		template: WEB_REPLY_TEMPLATE,
		body: [
			`${business}: we have your request and will get back to you.`,
			...(input.extra === undefined ? [] : [input.extra]),
			...(reply_by === "sms" ? ["Reply STOP to opt out."] : []),
		].join(" "),
	});
}
