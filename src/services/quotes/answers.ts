import { and, desc, eq } from "drizzle-orm";
import { estimateAnswers } from "../../db/schema.js";
import { redactCardNumbers } from "../../domain/safety/redact_card_numbers.js";
import { recordAudit } from "../audit.js";
import type { ServiceDeps } from "../deps.js";
import { type CustomerEstimate, customerEstimate } from "./customer_view.js";
import { linkUntil } from "./links.js";

/*
 * A customer on an estimate's link (lane quotes, D-166, plan F-05, decision D5: a typed name, a tick
 * and a recorded time are enough for now; ask counsel before the first real customer).
 *
 * The public site sees only what the token names: one version of one estimate. It reads the estimate
 * and inserts an answer; it never changes the estimate (the public role may not), so the owner's side
 * applies an acceptance later (services/office/quote_answers.ts), checking it again against the
 * estimate as it then stands. What is refused here:
 * - a token that is not ours, altered, or past its time ("ended");
 * - a version that is no longer the estimate's current one ("changed");
 * - an estimate that is not out with the customer, or whose last day is over ("closed", "expired");
 * - an acceptance whose shown hash is not the hash of the version now ("changed").
 */

export type LinkState =
	| { readonly status: "ended" }
	| { readonly status: "changed" }
	| { readonly status: "expired"; readonly view: CustomerEstimate }
	| { readonly status: "closed"; readonly view: CustomerEstimate }
	| {
			readonly status: "accepted";
			readonly view: CustomerEstimate;
			readonly signer_name: string;
			readonly answered_at: Date;
	  }
	| { readonly status: "open"; readonly view: CustomerEstimate };

/** What the estimate's link shows now. */
export async function openEstimateLink(
	deps: ServiceDeps,
	token: string,
): Promise<LinkState> {
	const now = deps.clock.now();
	const link = deps.estimate_links?.read(token, now);
	if (link === undefined) return { status: "ended" };
	const view = await customerEstimate(
		deps.db,
		deps.config.business.name,
		link.estimate_id,
		link.version,
	);
	if (view === undefined) return { status: "ended" };
	// The token's own time is checked by read(); this is the same rule from the record, so a link
	// written under other settings ends when this version's does.
	if (linkUntil(deps.config, view.version_made_at, view.valid_until) < now)
		return { status: "ended" };
	const [accepted] = await deps.db
		.select({
			name: estimateAnswers.signerName,
			at: estimateAnswers.answeredAt,
		})
		.from(estimateAnswers)
		.where(
			and(
				eq(estimateAnswers.estimateId, link.estimate_id),
				eq(estimateAnswers.version, link.version),
				eq(estimateAnswers.kind, "accepted"),
			),
		)
		.orderBy(desc(estimateAnswers.answeredAt))
		.limit(1);
	if (accepted !== undefined && view.current_version === link.version)
		return {
			status: "accepted",
			view,
			signer_name: accepted.name ?? "",
			answered_at: accepted.at,
		};
	if (view.current_version !== link.version) return { status: "changed" };
	if (view.state !== "sent") return { status: "closed", view };
	if (view.valid_until !== null && view.valid_until < now)
		return { status: "expired", view };
	return { status: "open", view };
}

export const MAX_SIGNER_NAME = 120;
export const MAX_QUESTION = 1000;

export type AnswerInput =
	| {
			readonly kind: "accepted";
			readonly token: string;
			readonly shown_hash: string;
			readonly signer_name: string;
			readonly agreed: boolean;
			/** The visitor's address as the site counts it (one /64 for IPv6). */
			readonly address: string;
	  }
	| {
			readonly kind: "question";
			readonly token: string;
			readonly shown_hash: string;
			readonly question: string;
			readonly address: string;
	  };

export type AnswerResult =
	| { readonly ok: true; readonly answer_id: string; readonly state: LinkState }
	| {
			readonly ok: false;
			readonly code:
				| "ended"
				| "changed"
				| "closed"
				| "expired"
				| "already_accepted"
				| "bad_name"
				| "not_agreed"
				| "bad_question";
			readonly state: LinkState;
	  };

/** Letters of any script, spaces, and . ' - between words. No digits, no symbols. */
const NAME = /^\p{L}[\p{L}\p{M}'’.\- ]*$/u;

/** The name as typed, spaces folded; undefined when it is not a name. */
export function signerName(text: string): string | undefined {
	const name = text.normalize("NFC").replace(/\s+/g, " ").trim();
	if (name.length < 2 || name.length > MAX_SIGNER_NAME) return undefined;
	return NAME.test(name) ? name : undefined;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** Records the customer's answer, or says why not. Never changes the estimate. */
export async function answerEstimate(
	deps: ServiceDeps,
	input: AnswerInput,
): Promise<AnswerResult> {
	const state = await openEstimateLink(deps, input.token);
	const no = (code: Exclude<AnswerResult, { ok: true }>["code"]) =>
		({ ok: false, code, state }) as const;
	if (state.status === "ended") return no("ended");
	if (state.status === "changed") return no("changed");
	if (state.status === "accepted")
		return no(input.kind === "accepted" ? "already_accepted" : "closed");
	if (state.status === "closed") return no("closed");
	if (state.status === "expired") return no("expired");
	const { view } = state;
	if (!HEX64.test(input.shown_hash) || input.shown_hash !== view.version_hash)
		return no("changed");
	const links = deps.estimate_links;
	if (links === undefined) return no("ended");
	const at = deps.clock.now();
	let words: { signerName: string | null; question: string | null };
	if (input.kind === "accepted") {
		const name = signerName(input.signer_name);
		if (name === undefined) return no("bad_name");
		if (!input.agreed) return no("not_agreed");
		words = { signerName: name, question: null };
	} else {
		const text = redactCardNumbers(
			input.question.replace(/\s+$/g, ""),
		).text.trim();
		if (text.length < 2 || text.length > MAX_QUESTION)
			return no("bad_question");
		words = { signerName: null, question: text };
	}
	const [row] = await deps.db
		.insert(estimateAnswers)
		.values({
			id: deps.ids.uuid(),
			estimateId: view.estimate_id,
			version: view.version,
			versionHash: view.version_hash,
			kind: input.kind,
			...words,
			addressHash: links.hashAddress(input.address),
			answeredAt: at,
		})
		// One acceptance per version: a second press, or two at once, finds the first.
		.onConflictDoNothing()
		.returning({ id: estimateAnswers.id });
	if (row === undefined)
		return {
			ok: false,
			code: "already_accepted",
			state: await openEstimateLink(deps, input.token),
		};
	// The audit names the answer and the version hash, never what was typed.
	await recordAudit(deps.db, {
		actor_type: "system",
		actor_id: "website",
		action:
			input.kind === "accepted"
				? "estimate_accepted_on_link"
				: "estimate_question_on_link",
		entity_type: "estimate",
		entity_id: view.estimate_id,
		data: {
			answer_id: row.id,
			version: view.version,
			version_hash: view.version_hash,
			total_minor: view.total_minor,
		},
		at,
	});
	return {
		ok: true,
		answer_id: row.id,
		state: await openEstimateLink(deps, input.token),
	};
}
