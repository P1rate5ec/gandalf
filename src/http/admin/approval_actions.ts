import { z } from "zod";
import { CANNOT_APPROVE } from "../../domain/delivery/card_address.js";
import type { ServiceDeps } from "../../services/deps.js";
import {
	approveCampaignRun,
	cancelCampaignRun,
} from "../../services/follow_ups/owner_campaigns.js";
import {
	type OwnerResult,
	SEEN_CHANGED,
} from "../../services/follow_ups/owner_common.js";
import {
	approveShownFollowUp,
	declineShownFollowUp,
} from "../../services/follow_ups/waiting.js";
import type {
	AnswerResult,
	MessagePort,
} from "../../services/office/approvals_types.js";
import {
	DOCUMENT_KINDS,
	type DocumentSeen,
} from "../../services/office/release.js";
import { withdrawalOf } from "../../services/office/withdrawn.js";

/*
 * The seven answers of /approvals: which fields each form sends, which service answers, and what is
 * said of a refusal. Each needs what was shown; nothing is decided here.
 */

export interface AnswerDeps {
	readonly services: ServiceDeps;
	readonly messages: MessagePort | undefined;
}

export type Said =
	| { readonly said: "done" | "missing" }
	/** The list again, with this over it. */
	| {
			readonly said: "again";
			readonly notice: string;
			readonly estimate_id?: string;
	  }
	| {
			readonly said: "refused";
			readonly status: 400 | 422 | 503;
			readonly words: string;
	  };

/** undefined: the form's fields are not the answer's fields. */
export type ApprovalAnswer = (
	deps: AnswerDeps,
	fields: unknown,
) => Promise<{ readonly back: string; readonly outcome: Said }> | undefined;

export const INCOMPLETE = "The form was not complete. Look again.";
const CHANGED: Said = {
	said: "again",
	notice: "This changed since you saw it. Look again.",
};
const ANSWERED: Said = { said: "again", notice: "Already answered." };
const DONE: Said = { said: "done" };
const MISSING: Said = { said: "missing" };
const refused = (words: string, status: 400 | 422 | 503 = 422): Said => ({
	said: "refused",
	status,
	words,
});

/** Where an answer goes back to. No address of a form is followed. */
const BACK = { home: "/", approvals: "/approvals" } as const;
const from = z.enum(["home", "approvals"]);
const id = z.uuid();
const sha = z.string().regex(/^[0-9a-f]{64}$/);

/** `none`, or a document as it was shown: kind:id:version:milliseconds. */
const document = z.string().transform((value, ctx): DocumentSeen | null => {
	if (value === "none") return null;
	const [kind, doc, version, ms] =
		/^([a-z_]+):([0-9a-f-]{36}):(\d{1,9}):(\d{1,15})$/.exec(value)?.slice(1) ??
		[];
	const known = DOCUMENT_KINDS.find((one) => one === kind);
	if (known !== undefined && id.safeParse(doc).success)
		return {
			kind: known,
			id: doc ?? "",
			version: Number(version),
			updated_at_ms: Number(ms),
		};
	ctx.addIssue({ code: "custom", message: "not a document" });
	return z.NEVER;
});
export const documentField = (seen: DocumentSeen | null): string =>
	seen === null
		? "none"
		: `${seen.kind}:${seen.id}:${seen.version}:${seen.updated_at_ms}`;

function answer<S extends z.ZodType<{ from: "home" | "approvals" }, unknown>>(
	schema: S,
	run: (deps: AnswerDeps, input: z.output<S>) => Promise<Said>,
): ApprovalAnswer {
	return (deps, fields) => {
		const parsed = schema.safeParse(fields ?? {});
		if (!parsed.success) return undefined;
		const back = BACK[parsed.data.from];
		return run(deps, parsed.data).then((outcome) => ({ back, outcome }));
	};
}

/** Nobody answered it, or somebody did: what is said of a message that waits no more. */
async function notWaiting(
	deps: AnswerDeps,
	message_id: string,
	seen: DocumentSeen | null,
): Promise<Said> {
	const gone = await withdrawalOf(deps.services, message_id, seen);
	switch (gone?.why) {
		case undefined:
			return ANSWERED;
		case "visit":
			return {
				said: "again",
				notice: "This message was withdrawn because the visit changed.",
			};
		case "estimate":
			return {
				said: "again",
				notice: "The estimate was changed, so this message was withdrawn.",
				estimate_id: gone.estimate_id,
			};
		case "other":
			return { said: "again", notice: "This message was withdrawn." };
	}
}

async function message(
	deps: AnswerDeps,
	shown: { readonly id: string; readonly document: DocumentSeen | null },
	ask: (port: MessagePort) => Promise<AnswerResult>,
): Promise<Said> {
	if (deps.messages === undefined)
		return refused("Messages cannot be answered now.", 503);
	const result = await ask(deps.messages);
	if (result.ok) return DONE;
	const { error } = result;
	switch (error.code) {
		case "not_found":
			return MISSING;
		case "changed":
			return CHANGED;
		case "not_waiting":
			return notWaiting(deps, shown.id, shown.document);
		case "document_refused":
			return refused(error.message);
		case "has_document":
			return refused(
				"This message goes with a document: make a new version of the document.",
			);
		case "bad_words":
			return refused(
				"These words cannot be used. Write 1 to 4000 characters, with no card number and no control characters.",
				400,
			);
		case "no_name":
			return refused("This cannot be answered here.");
		case "holds_card":
			return refused(CANNOT_APPROVE);
		case "flagged":
			return refused(`Look at these words first. ${error.reasons.join(" ")}`);
	}
}

/** What the follow-up services answer. */
function ofOwner(result: OwnerResult<unknown>): Said {
	if (result.ok) return DONE;
	const { code, message: reason } = result.error;
	if (code === "not_found") return MISSING;
	if (code === "invalid_transition") return ANSWERED;
	return code === "not_allowed" &&
		(Object.values(SEEN_CHANGED) as string[]).includes(reason)
		? CHANGED
		: refused(reason);
}

/** The written-draft check's codes the card showed (D-179): `none`, or codes joined by commas. */
const flagsSeen = z.string().regex(/^[a-z_]{1,40}(?:,[a-z_]{1,40}){0,19}$/);
/** A no needs nothing of the check; the field is let in (and not used) so a yes's fields still say no. */
const onMessage = z.strictObject({
	id,
	content_sha256: sha,
	document,
	flags_seen: flagsSeen.optional(),
	from,
});
/** A yes says what the check had found where it was given (D-179); the page always sends it. */
const onApprove = z.strictObject({
	id,
	content_sha256: sha,
	document,
	flags_seen: flagsSeen,
	from,
});
const onCampaign = z.strictObject({ id, content_sha256: sha, from });

export const APPROVAL_ANSWERS: ReadonlyMap<string, ApprovalAnswer> = new Map([
	[
		"message/approve",
		answer(onApprove, (deps, input) =>
			message(deps, input, (port) =>
				port.approve({
					message_id: input.id,
					content_sha256: input.content_sha256,
					document: input.document,
					flags_seen: input.flags_seen,
				}),
			),
		),
	],
	[
		"message/drop",
		answer(onMessage, (deps, input) =>
			message(deps, input, (port) =>
				port.drop({
					message_id: input.id,
					content_sha256: input.content_sha256,
					document: input.document,
				}),
			),
		),
	],
	[
		"message/change",
		answer(
			z.strictObject({ id, content_sha256: sha, body: z.string(), from }),
			(deps, input) =>
				message(deps, { id: input.id, document: null }, (port) =>
					port.change({
						message_id: input.id,
						content_sha256: input.content_sha256,
						body: input.body,
					}),
				),
		),
	],
	[
		"follow-up/approve",
		answer(
			z.strictObject({ id, payload_sha256: sha, from }),
			async ({ services }, input) =>
				ofOwner(
					await approveShownFollowUp(services, {
						queue_id: input.id,
						payload_sha256: input.payload_sha256,
					}),
				),
		),
	],
	[
		"follow-up/decline",
		answer(
			z.strictObject({
				id,
				/** What was on the screen; `none` where it had no words. */
				payload_sha256: z.union([sha, z.literal("none").transform(() => null)]),
				from,
			}),
			async ({ services }, input) =>
				ofOwner(
					await declineShownFollowUp(services, {
						queue_id: input.id,
						shown_sha256: input.payload_sha256,
					}),
				),
		),
	],
	[
		"campaign/approve",
		answer(onCampaign, async ({ services }, input) =>
			ofOwner(
				await approveCampaignRun(services, {
					run_id: input.id,
					content_sha256: input.content_sha256,
				}),
			),
		),
	],
	[
		"campaign/cancel",
		answer(onCampaign, async ({ services }, input) =>
			ofOwner(
				await cancelCampaignRun(services, {
					run_id: input.id,
					content_sha256: input.content_sha256,
				}),
			),
		),
	],
]);
