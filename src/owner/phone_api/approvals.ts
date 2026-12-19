import { createHash } from "node:crypto";
import {
	cardlessPair,
	holdsCardNumber,
	mayBeCardAddress,
	mayHoldCard,
	shownAddress,
} from "../../domain/delivery/card_address.js";
import { flagsSeen } from "../../domain/delivery/draft_check.js";
import type {
	ApprovalView,
	AssistantSurface,
} from "../../domain/owner_agent/surface.js";
import type { ConnectionsKit } from "../../services/connections/kit.js";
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
import { listApprovals } from "../../services/office/approvals.js";
import type {
	AnswerResult,
	ApprovalItem,
	MessagePort,
} from "../../services/office/approvals_types.js";
import {
	connectionApprovals,
	decideConnectionApproval,
} from "./connection_approvals.js";
import { decideReviewApproval, reviewApprovals } from "./review_approvals.js";
import {
	amountWords,
	clean,
	holdsCard,
	iso,
	isoOrNull,
	type Money,
	moneyOrNull,
} from "./shapes.js";

/*
 * GET /approvals and POST /approvals/:id: everything that waits for the owner's yes, as one list,
 * each with the exact words that a yes covers (`payload`) and their SHA-256. A yes is decided by
 * each queue's own function, and only when what is there now is byte for byte what the phone
 * showed: otherwise the answer is `changed` and nothing is done (invariant 3).
 *
 * Kinds: `assistant` (the owner agent's proposals, decided through the surface as `owner_phone`),
 * `message` (an outgoing message, with the document it carries), `follow_up` (an automatic
 * message), `campaign` (a prepared campaign run). Buyer requests and proposed facts are listed by
 * the record pages; they are answered on the computer, or through v2 (`/stock/requests`).
 */

export interface PhoneApproval {
	readonly id: string;
	readonly kind:
		| "assistant"
		| "message"
		| "follow_up"
		| "campaign"
		| "connection"
		| "review";
	readonly title: string;
	readonly summary: string;
	readonly payload: string;
	readonly payload_sha256: string;
	readonly expires_at: string | null;
	readonly money?: Money;
	readonly needs_face_id: boolean;
	/**
	 * `message` only: new words may be written (`POST /messages/:id/change`). True also for one
	 * whose words alone may hold a card number (FL-340): it cannot be approved until they are.
	 */
	readonly can_change_words?: boolean;
	/** `message` only: what the written-draft check found (D-179), in the program's words. */
	readonly checks?: readonly string[];
}

export interface ApprovalSources {
	readonly services: ServiceDeps;
	readonly surface: AssistantSurface;
	readonly messages: MessagePort | undefined;
	/** The owner's connections (D-157); absent: their drafts are listed but a yes is refused. */
	readonly connections?: ConnectionsKit | undefined;
}

const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

/** Matches no SHA-256 of any text: a probe that can never approve. */
const NO_HASH = "0".repeat(64);

const who = (name: string | null, to: string | null): string =>
	name === null ? (to ?? "no address") : `${name} (${to ?? "no address"})`;

/**
 * The words a yes covers, made the same way each time from what is on record now. `shown`: as
 * the phone is shown them (m-1): an address that may be a card number is D-116's line, and a card
 * number in the name or the words, or split between them, is the mark. Not shown: as stored, for
 * the check that refuses a yes.
 */
function payloadOf(
	item: ApprovalItem,
	shown = true,
): { payload: string; money?: Money } | undefined {
	const parts = (
		name: string | null,
		to: string | null,
		body: string | null,
	) => {
		if (!shown) return { name, to, body };
		const pair = cardlessPair(name, body);
		return { name: pair.name, to: shownAddress(to), body: pair.words };
	};
	switch (item.kind) {
		case "message": {
			const doc = item.document;
			const money =
				doc === null
					? undefined
					: (moneyOrNull(doc.total_minor, doc.currency) ?? undefined);
			const { name, to, body } = parts(item.recipient_name, item.to, item.body);
			const lines = [
				`Send by ${item.channel} to ${who(name, to)}`,
				`Template: ${item.template}`,
				...(doc === null
					? []
					: [
							`With ${doc.kind.replace("_", " ")} ${doc.number}, version ${doc.version}${
								money === undefined
									? ""
									: `, total ${amountWords(money.minor, money.currency)}`
							}`,
						]),
				"",
				body ?? "",
				// D-179: what the written-draft check found is part of what a yes covers.
				...(item.flags.length === 0 || (shown && itemHoldsCard(item))
					? []
					: [
							"",
							"Look before you approve:",
							...item.flags.map((flag) => `- ${flag.why}`),
						]),
			];
			return {
				payload: lines.join("\n"),
				...(money === undefined ? {} : { money }),
			};
		}
		case "follow_up": {
			if (item.body === null) return undefined;
			const { name, to, body } = parts(item.recipient_name, item.to, item.body);
			return {
				payload: [
					`Send by ${item.channel} to ${who(name, to)}`,
					`Automation: ${item.trigger_id}`,
					"",
					body ?? "",
				].join("\n"),
			};
		}
		case "campaign":
			return {
				payload: [
					`Campaign ${item.trigger_id} to ${item.audience_count} people${
						item.first_names.length === 0
							? ""
							: ` (${item.first_names.join(", ")})`
					}`,
					...(item.subject === null ? [] : [`Subject: ${item.subject}`]),
					...item.templates.flatMap((t) => ["", `By ${t.channel}:`, t.body]),
				].join("\n"),
			};
		default:
			return undefined;
	}
}

/** New words can mend it: its address and the person's name alone hold no card number (FL-340). */
const wordsCanMend = (item: {
	readonly to: string | null;
	readonly recipient_name: string | null;
}): boolean =>
	!mayBeCardAddress(item.to) && !holdsCardNumber(item.recipient_name, null);

/**
 * A yes never covers words the phone could not show whole: a card number anywhere in them as
 * stored, an address that may be one, or one split between the person's name and the words.
 */
function itemHoldsCard(item: ApprovalItem): boolean {
	const raw = payloadOf(item, false);
	if (raw !== undefined && holdsCard(raw.payload)) return true;
	return item.kind === "message" || item.kind === "follow_up"
		? mayHoldCard({
				address: item.to,
				name: item.recipient_name,
				words: item.body,
			})
		: false;
}

const TITLES = {
	message: "Send this message?",
	follow_up: "Send this automatic message?",
	campaign: "Start this campaign?",
	assistant: "Your assistant asks",
} as const;

/**
 * What the phone is shown of an assistant's approval: the surface's words (invisible characters
 * spelled out), any skill's files after them, card numbers removed. The phone's hash is of these
 * bytes; the stored approval keeps its own hash of the raw words.
 */
function assistantPayload(row: ApprovalView): string {
	return clean(
		row.attachment === undefined
			? row.payload
			: `${row.payload}\n\n${row.attachment}`,
	);
}

/** The words of an assistant's approval before card numbers are removed. */
const assistantRaw = (row: ApprovalView): string =>
	row.attachment === undefined
		? row.payload
		: `${row.payload}\n\n${row.attachment}`;

/** The merged list; a source that cannot be read is left out and named in `failed`. */
export async function phoneApprovals(
	sources: ApprovalSources,
): Promise<{ approvals: PhoneApproval[]; failed: readonly string[] }> {
	const { services, surface, messages } = sources;
	const read = await listApprovals(services, { messages });
	const out: PhoneApproval[] = [];
	const failed = [...read.failed];
	for (const item of read.items) {
		if (
			item.kind !== "message" &&
			item.kind !== "follow_up" &&
			item.kind !== "campaign"
		)
			continue;
		const made = payloadOf(item);
		if (made === undefined) continue;
		const payload = clean(made.payload);
		out.push({
			id: `${item.kind}:${item.id}`,
			kind: item.kind,
			title: TITLES[item.kind],
			summary: clean(
				item.kind === "campaign"
					? `${item.audience_count} people, ${item.templates.length} message(s)`
					: `${item.channel} to ${cardlessPair(item.recipient_name, item.body).name ?? "someone without a name"}`,
			),
			payload,
			payload_sha256: sha256(payload),
			expires_at: isoOrNull(item.expires_at),
			...(made.money === undefined ? {} : { money: made.money }),
			// Each sends to a customer.
			needs_face_id: true,
			...(item.kind === "message"
				? {
						can_change_words: item.document === null && wordsCanMend(item),
						checks: itemHoldsCard(item)
							? []
							: item.flags.map((flag) => clean(flag.why)),
					}
				: {}),
		});
	}
	// The office list leaves out an assistant line that asks about an item it already shows.
	const shown = new Set(
		read.items.filter((i) => i.kind === "assistant").map((i) => i.id),
	);
	const all = read.failed.includes("the assistant");
	try {
		for (const row of await surface.approvals())
			if (all || shown.has(row.id)) {
				const payload = assistantPayload(row);
				out.push({
					id: `assistant:${row.id}`,
					kind: "assistant",
					title: TITLES.assistant,
					summary: clean(row.summary),
					// The bytes the phone shows, and the hash of exactly those bytes.
					payload,
					payload_sha256: sha256(payload),
					expires_at: iso(row.expires_at),
					// Money, deletes, sends and the computer: every act the assistant asks about.
					needs_face_id: true,
				});
			}
	} catch {
		failed.push("the assistant");
	}
	try {
		out.push(...(await connectionApprovals(services)));
	} catch {
		failed.push("the connections");
	}
	try {
		out.push(...(await reviewApprovals(services)));
	} catch {
		failed.push("the review replies");
	}
	return { approvals: out, failed };
}

/**
 * `changed`: what was shown is not what is there now (a hash, version or content mismatch).
 * `refused` (review m7): the computer said no for another reason (a tampered record, a channel or
 * act not permitted, an unknown code); nothing was done, and the owner answers it on the computer.
 */
export type Decision =
	| {
			readonly outcome:
				| "approved"
				| "declined"
				| "changed"
				| "expired"
				| "refused";
	  }
	| {
			readonly refused:
				| "not_found"
				| "already_answered"
				| "unavailable"
				| "holds_card";
	  };

const ofOwner = (
	result: OwnerResult<unknown>,
	answer: "approve" | "decline",
): Decision => {
	if (result.ok)
		return { outcome: answer === "approve" ? "approved" : "declined" };
	const { code, message } = result.error;
	if (code === "not_found") return { refused: "not_found" };
	if (code === "invalid_transition") return { refused: "already_answered" };
	if ((Object.values(SEEN_CHANGED) as string[]).includes(message))
		return { outcome: "changed" };
	if (/expired|lapsed|too late/i.test(message)) return { outcome: "expired" };
	return { outcome: "refused" };
};

const ofMessage = (
	result: AnswerResult,
	answer: "approve" | "decline",
): Decision => {
	if (result.ok)
		return { outcome: answer === "approve" ? "approved" : "declined" };
	switch (result.error.code) {
		case "not_found":
			return { refused: "not_found" };
		case "not_waiting":
			return { refused: "already_answered" };
		case "changed":
			return { outcome: "changed" };
		case "holds_card":
			return { refused: "holds_card" };
		default:
			return { outcome: "refused" };
	}
};

const ID =
	/^(message|follow_up|campaign|assistant|connection|review):([0-9a-f-]{36})$/;

/** One answer, by the hash of what the phone showed. */
export async function decidePhoneApproval(
	sources: ApprovalSources,
	input: { id: string; answer: "approve" | "decline"; shown_sha256: string },
): Promise<Decision> {
	const parsed = ID.exec(input.id);
	if (parsed === null) return { refused: "not_found" };
	const [, kind, id] = parsed as unknown as [
		string,
		PhoneApproval["kind"],
		string,
	];
	const { services, surface, messages } = sources;
	const { answer, shown_sha256 } = input;
	if (kind === "review")
		return decideReviewApproval(services, sources.connections, {
			id,
			answer,
			shown_sha256,
		});
	if (kind === "connection")
		return decideConnectionApproval(services, sources.connections, {
			id,
			answer,
			shown_sha256,
		});
	if (kind === "assistant") {
		// The phone's hash is of the bytes it was shown: check it against those bytes as they are
		// now, then decide the approval by its own stored hash. Not listed (answered, gone, or past
		// the list's end): nothing the phone showed can be checked, so a yes is never given; a probe
		// with a hash that matches nothing tells "not found" from "changed".
		let rows: readonly ApprovalView[];
		try {
			rows = await surface.approvals();
		} catch {
			return { refused: "unavailable" };
		}
		const row = rows.find((one) => one.id === id);
		let stored: string;
		if (row === undefined) {
			if (answer === "approve") {
				const probe = await surface.decide({
					approval_id: id,
					shown_sha256: NO_HASH,
					answer,
					via: "owner_phone",
				});
				return !probe.ok && probe.code === "not_found"
					? { refused: "not_found" }
					: { outcome: "changed" };
			}
			stored = NO_HASH;
		} else {
			if (sha256(assistantPayload(row)) !== shown_sha256)
				return { outcome: "changed" };
			// A yes never covers words the phone could not show whole.
			if (answer === "approve" && holdsCard(assistantRaw(row)))
				return { refused: "holds_card" };
			stored = row.payload_sha256;
		}
		const done = await surface.decide({
			approval_id: id,
			shown_sha256: stored,
			answer,
			via: "owner_phone",
		});
		if (done.ok)
			return { outcome: answer === "approve" ? "approved" : "declined" };
		switch (done.code) {
			case "not_found":
				return { refused: "not_found" };
			case "expired":
				return { outcome: "expired" };
			case "already_answered":
			case "run_not_live":
				return { refused: "already_answered" };
			case "hash_mismatch":
				return { outcome: "changed" };
			default:
				// tampered, not_permitted, invalid_expiry, and any code added later.
				return { outcome: "refused" };
		}
	}
	// What is there now, made into words the same way as the list did.
	const read = await listApprovals(services, { messages });
	const item = read.items.find((one) => one.kind === kind && one.id === id);
	if (item === undefined)
		return read.failed.length > 0
			? { refused: "unavailable" }
			: { refused: "not_found" };
	const made = payloadOf(item);
	if (made === undefined) return { outcome: "changed" };
	if (sha256(clean(made.payload)) !== shown_sha256)
		return { outcome: "changed" };
	// A yes never covers words the phone could not show whole.
	if (answer === "approve" && itemHoldsCard(item))
		return { refused: "holds_card" };
	switch (item.kind) {
		case "message": {
			if (messages === undefined) return { refused: "unavailable" };
			const seen = {
				message_id: item.id,
				content_sha256: item.content_sha256,
				// The payload the phone showed, and hashed, holds what the check found (D-179).
				flags_seen: flagsSeen(item.flags),
				document:
					item.document === null
						? null
						: {
								kind: item.document.kind,
								id: item.document.id,
								version: item.document.version,
								updated_at_ms: item.document.updated_at_ms,
							},
			};
			return ofMessage(
				answer === "approve"
					? await messages.approve(seen)
					: await messages.drop(seen),
				answer,
			);
		}
		case "follow_up":
			if (item.expires_at !== null && item.expires_at <= services.clock.now())
				return { outcome: "expired" };
			// No shown hash on record: nothing binds a yes to these words (review m7: refused, not changed).
			if (answer === "approve" && item.shown_sha256 === null)
				return { outcome: "refused" };
			return ofOwner(
				answer === "approve" && item.shown_sha256 !== null
					? await approveShownFollowUp(services, {
							queue_id: item.id,
							payload_sha256: item.shown_sha256,
						})
					: await declineShownFollowUp(services, {
							queue_id: item.id,
							shown_sha256: item.shown_sha256,
						}),
				answer,
			);
		case "campaign":
			if (item.expires_at !== null && item.expires_at <= services.clock.now())
				return { outcome: "expired" };
			return ofOwner(
				answer === "approve"
					? await approveCampaignRun(services, {
							run_id: item.id,
							content_sha256: item.content_sha256,
						})
					: await cancelCampaignRun(services, {
							run_id: item.id,
							content_sha256: item.content_sha256,
						}),
				answer,
			);
		default:
			return { refused: "not_found" };
	}
}

/** A waiting message as the approvals list shows it now: the hash shown, and its own hash. */
export async function messageNow(
	sources: ApprovalSources,
	message_id: string,
): Promise<{ payload_sha256: string; content_sha256: string } | undefined> {
	const read = await listApprovals(sources.services, {
		messages: sources.messages,
	});
	const item = read.items.find(
		(one) => one.kind === "message" && one.id === message_id,
	);
	if (item === undefined || item.kind !== "message") return undefined;
	const made = payloadOf(item);
	if (made === undefined) return undefined;
	return {
		payload_sha256: sha256(clean(made.payload)),
		content_sha256: item.content_sha256,
	};
}
