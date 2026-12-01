import { eq } from "drizzle-orm";
import { webInquiries } from "../../db/schema.js";
import {
	type EmergencyLexicon,
	redactCardsInNormalForm,
	screenForEmergency,
} from "../../domain/safety/index.js";
import type { WebFormProvider } from "../../domain/shared/web_forms.js";
import { endCall, startCall } from "../calls.js";
import type { CallerDetailsInput } from "../contacts.js";
import { inTransaction, type ServiceDeps, type Tx } from "../deps.js";
import { raiseUrgent } from "../urgent.js";

/*
 * What every form of the website shares. One form sent is one ended `calls` row with no caller
 * ID, so everything filed from it goes through the services a call uses, and the same form sent
 * twice (a double click, a reload, a retry) finds the row and files nothing again.
 */

export type InquiryKind =
	| "estimate"
	| "booking"
	| "booking_request"
	| "change_request";

export interface VisitorDetails {
	readonly full_name: string;
	readonly phone?:
		| { readonly e164: string }
		| { readonly raw: string }
		| undefined;
	readonly email?: string | undefined;
}

export function callerDetailsOf(v: VisitorDetails): CallerDetailsInput {
	return {
		full_name: v.full_name,
		...(v.phone === undefined
			? {}
			: "e164" in v.phone
				? { phone_e164: v.phone.e164 }
				: { phone_raw: v.phone.raw }),
		...(v.email === undefined ? {} : { email: v.email }),
	};
}

/**
 * What a visitor typed, without card numbers (invariant 6), counted in the digit normal form
 * (D-137). Text with none comes back in that form, which is the text itself when it holds no
 * invisible character, mark or non-ASCII digit.
 */
export function withoutCards(text: string): string {
	const cleaned = redactCardsInNormalForm(text);
	return cleaned.redactions === 0 ? cleaned.normal : cleaned.text;
}

export function isDangerous(
	words: readonly (string | undefined)[],
	lexicon: EmergencyLexicon,
): boolean {
	return screenForEmergency(words.join(". "), lexicon).is_emergency;
}

export async function raiseWebUrgent(
	deps: ServiceDeps,
	call_id: string,
): Promise<void> {
	await raiseUrgent(deps, call_id, {
		body: "A form on the website describes a danger. Read the request and call back first.",
		actor: "system",
	});
}

export type InquiryRow = typeof webInquiries.$inferSelect;

/**
 * One form, filed once: `file` runs in the transaction that makes the row, or the inquiry the
 * same form made before is returned. A second copy sent at the same time waits for the first.
 */
export async function fileOnce(
	deps: ServiceDeps,
	input: {
		provider: WebFormProvider;
		submission_key: string;
	},
	file: (
		tx: Tx,
		txDeps: ServiceDeps,
		call_id: string,
	) => Promise<{
		kind: InquiryKind;
		lead_id?: string | undefined;
		contact_id?: string | undefined;
	}>,
): Promise<{ inquiry: InquiryRow; created: boolean }> {
	return inTransaction(deps, async (tx, txDeps) => {
		const { call } = await startCall(txDeps, {
			provider: input.provider,
			provider_call_id: input.submission_key,
			from_e164: null,
			to_e164: null,
			is_simulated: false,
		});
		const [known] = await tx
			.select()
			.from(webInquiries)
			.where(eq(webInquiries.callId, call.id));
		if (known !== undefined) return { inquiry: known, created: false };
		const filed = await file(tx, txDeps, call.id);
		const now = deps.clock.now();
		const [inquiry] = await tx
			.insert(webInquiries)
			.values({
				id: txDeps.ids.uuid(),
				kind: filed.kind,
				callId: call.id,
				leadId: filed.lead_id ?? null,
				contactId: filed.contact_id ?? null,
				receivedAt: now,
				createdAt: now,
			})
			.returning();
		await endCall(txDeps, call.id, "assistant_hangup");
		if (inquiry === undefined) throw new Error("the inquiry was not stored");
		return { inquiry, created: true };
	});
}
