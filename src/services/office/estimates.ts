import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
	contacts,
	estimates,
	estimateVersions,
	leads,
	productRequests,
} from "../../db/schema.js";
import {
	canMove,
	ESTIMATE_EDGES,
	REVISABLE,
} from "../../domain/office/machines.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import type {
	EstimateState,
	TaxStatus,
} from "../../domain/office/vocabulary.js";
import { estimateMessage, lineWords } from "../../domain/office/wording.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { recordContactEvent } from "../follow_ups/owner_consent.js";
import {
	createJob,
	recordEstimateSent,
	recordProductQuoteSent,
} from "../follow_ups/owner_jobs.js";
import { advanceLeadInTx } from "../lead_status.js";
import { type Day, dayWords, endOfDay } from "./days.js";
import {
	type LineInput,
	type PricedDocument,
	priceLines,
	readLines,
	storeLines,
	totalColumns,
} from "./lines.js";
import {
	type Channel,
	isWritten,
	messageToContact,
	withdrawMessage,
} from "./messages.js";
import type { Origin } from "./owner_words.js";
import { estimateLinkFor } from "./quote_links.js";
import { undoable, wouldRefuse } from "./undo.js";

/*
 * Estimates: priced from the price book or the owner's words (lines.ts), in versions. The
 * owner approves, sends, and records the customer's answer; each act names the version and
 * the total it is about, and is refused if either has changed. Sending writes a message into
 * the outbox, where it waits for the owner's release; only then (or when the owner records that
 * they sent it themselves) is quote_sent recorded, so that functions 8 and 27 follow up.
 */

const NO_ESTIMATE = () => refuse("not_found", "There is no such estimate.");

type Row = typeof estimates.$inferSelect;

export async function lockEstimate(
	tx: Tx,
	id: string,
): Promise<Row | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await tx
		.select()
		.from(estimates)
		.where(eq(estimates.id, id))
		.for("update");
	return row;
}

const textInput = z.strictObject({
	title: z.string().max(400),
	notes: z.string().max(2000),
	/** D-166: what the customer agrees to; absent keeps what a revised estimate had. */
	terms: z.string().max(4000).optional(),
	valid_until: z.union([z.literal(""), z.iso.date()]),
});

interface Content {
	readonly title: string;
	readonly notes: string | null;
	/** Undefined: not given (a revision keeps the terms it had). */
	readonly terms?: string | null;
	readonly validUntil: Date | null;
}

const orNull = (text: string) => (text.trim() === "" ? null : text.trim());

function content(
	deps: ServiceDeps,
	input: { title: string; notes: string; terms?: string; valid_until: string },
): OwnerResult<Content> {
	const parsed = textInput.safeParse(input);
	if (!parsed.success)
		return refuse(
			"invalid_input",
			"A field is missing, too long, or not a date such as 2030-01-31.",
		);
	const title = textProblem("title", parsed.data.title, 200);
	if (title !== undefined) return refuse("invalid_input", `${title}.`);
	const validUntil =
		parsed.data.valid_until === ""
			? null
			: endOfDay(deps, parsed.data.valid_until as Day);
	if (validUntil === undefined)
		return refuse("not_allowed", "No business timezone is configured.");
	if (validUntil !== null && validUntil <= deps.clock.now())
		return refuse("invalid_input", "That last day is already over.");
	const terms = parsed.data.terms;
	return done({
		title: parsed.data.title.trim(),
		notes: orNull(parsed.data.notes),
		...(terms === undefined ? {} : { terms: orNull(terms) }),
		validUntil,
	});
}

async function storeVersion(
	tx: Tx,
	deps: ServiceDeps,
	estimate_id: string,
	version: number,
	what: Content,
	priced: PricedDocument,
): Promise<void> {
	await tx.insert(estimateVersions).values({
		id: deps.ids.uuid(),
		estimateId: estimate_id,
		version,
		title: what.title,
		notes: what.notes,
		terms: what.terms ?? null,
		...totalColumns(priced),
		createdAt: deps.clock.now(),
	});
	await storeLines(tx, deps, { estimate_id, version }, priced.lines);
}

export interface EstimateInput {
	readonly contact_id: string;
	/** "" for none. One of lead or product request, or neither. */
	readonly lead_id: string;
	readonly product_request_id: string;
	readonly title: string;
	readonly notes: string;
	/** D-166: what the customer agrees to; absent or "" for none. */
	readonly terms?: string | undefined;
	readonly valid_until: string;
	readonly lines: readonly LineInput[];
}

export interface EstimateDone {
	readonly estimate_id: string;
	readonly number: number;
	readonly version: number;
	readonly total_minor: number;
	readonly currency: string;
	readonly tax_status: TaxStatus;
}

const summary = (
	row: { id: string; number: number; version: number },
	priced: PricedDocument,
): EstimateDone => ({
	estimate_id: row.id,
	number: row.number,
	version: row.version,
	total_minor: priced.total_minor,
	currency: priced.currency,
	tax_status: priced.tax_status,
});

async function subjectProblem(
	tx: Tx,
	input: EstimateInput,
): Promise<string | undefined> {
	if (input.lead_id !== "" && input.product_request_id !== "")
		return "An estimate is for a lead or a product request, not both.";
	if (input.lead_id !== "") {
		const [lead] = isUuid(input.lead_id)
			? await tx
					.select({ contactId: leads.contactId })
					.from(leads)
					.where(eq(leads.id, input.lead_id))
			: [];
		if (lead?.contactId !== input.contact_id)
			return "That lead is not this contact's.";
	}
	if (input.product_request_id !== "") {
		const [request] = isUuid(input.product_request_id)
			? await tx
					.select({ contactId: productRequests.contactId })
					.from(productRequests)
					.where(eq(productRequests.id, input.product_request_id))
			: [];
		if (request?.contactId !== input.contact_id)
			return "That product request is not this contact's.";
	}
	return undefined;
}

/** A draft: nothing is approved, nothing leaves. */
export async function draftEstimate(
	deps: ServiceDeps,
	input: EstimateInput,
	origin: Origin,
): Promise<OwnerResult<EstimateDone>> {
	const what = content(deps, {
		title: input.title,
		notes: input.notes,
		...(input.terms === undefined ? {} : { terms: input.terms }),
		valid_until: input.valid_until,
	});
	if (!what.ok) return what;
	const priced = await priceLines(deps, origin, input.lines);
	if (!priced.ok) return priced;
	if (!isUuid(input.contact_id))
		return refuse("not_found", "There is no such contact.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [contact] = await tx
			.select({ deletedAt: contacts.deletedAt })
			.from(contacts)
			.where(eq(contacts.id, input.contact_id))
			.for("share");
		if (contact === undefined || contact.deletedAt !== null)
			return refuse("not_found", "There is no such contact.");
		const problem = await subjectProblem(tx, input);
		if (problem !== undefined) return refuse("invalid_input", problem);
		const at = deps.clock.now();
		const [row] = await tx
			.insert(estimates)
			.values({
				id: deps.ids.uuid(),
				contactId: input.contact_id,
				leadId: input.lead_id === "" ? null : input.lead_id,
				productRequestId:
					input.product_request_id === "" ? null : input.product_request_id,
				...what.value,
				terms: what.value.terms ?? null,
				...totalColumns(priced.value),
				createdAt: at,
				updatedAt: at,
			})
			.returning();
		if (row === undefined) return NO_ESTIMATE();
		await storeVersion(tx, txDeps, row.id, 1, what.value, priced.value);
		await auditOwner(tx, deps, "estimate_drafted", "estimate", row.id, {
			lines: priced.value.lines.length,
			total_minor: priced.value.total_minor,
		});
		return done(summary(row, priced.value));
	});
}

/** A new version: a draft again, whatever was approved or sent before. */
export async function reviseEstimate(
	deps: ServiceDeps,
	input: {
		estimate_id: string;
		title: string;
		notes: string;
		/** D-166: absent keeps the terms the estimate had. */
		terms?: string | undefined;
		valid_until: string;
		lines: readonly LineInput[];
		/** Takes back an approval or a sending; without it only a draft is changed. */
		reopen: boolean;
	},
	origin: Origin,
): Promise<OwnerResult<EstimateDone>> {
	const what = content(deps, {
		title: input.title,
		notes: input.notes,
		...(input.terms === undefined ? {} : { terms: input.terms }),
		valid_until: input.valid_until,
	});
	if (!what.ok) return what;
	const priced = await priceLines(deps, origin, input.lines);
	if (!priced.ok) return priced;
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockEstimate(tx, input.estimate_id);
		if (row === undefined) return NO_ESTIMATE();
		if (!REVISABLE.includes(row.state as EstimateState))
			return refuse(
				"invalid_transition",
				"An accepted estimate is changed by a change order.",
			);
		if (row.state !== "draft" && !input.reopen)
			return refuse(
				"invalid_transition",
				`The estimate is ${row.state.replace("_", " ")}; changing it takes that back, which the owner decides.`,
			);
		await withdrawMessage(tx, row.messageId);
		const version = row.version + 1;
		const kept = { ...what.value, terms: what.value.terms ?? row.terms };
		await tx
			.update(estimates)
			.set({
				...kept,
				...totalColumns(priced.value),
				version,
				state: "draft",
				approvedAt: null,
				approvedBy: null,
				sentAt: null,
				messageId: null,
				closedAt: null,
				updatedAt: deps.clock.now(),
			})
			.where(eq(estimates.id, row.id));
		await storeVersion(tx, txDeps, row.id, version, kept, priced.value);
		await auditOwner(tx, deps, "estimate_revised", "estimate", row.id, {
			version,
			total_minor: priced.value.total_minor,
		});
		return done(summary({ ...row, version }, priced.value));
	});
}

/** What the owner saw when they said yes. */
export interface Seen {
	readonly estimate_id: string;
	/** The number read out to the owner, when one was. */
	readonly number?: number;
	readonly version: number;
	readonly total_minor: number;
}

const changed = (row: Row, seen: Seen) =>
	row.version !== seen.version ||
	row.totalMinor !== seen.total_minor ||
	(seen.number !== undefined && seen.number !== row.number)
		? refuse("not_allowed", "The estimate has changed since. Look at it again.")
		: undefined;

const move = (tx: Tx, row: Row, set: Partial<Row>) =>
	tx.update(estimates).set(set).where(eq(estimates.id, row.id));

export async function stepEstimate(
	deps: ServiceDeps,
	input: Seen & { to: "approved" | "accepted" | "declined" | "expired" },
): Promise<OwnerResult<{ estimate_id: string; state: string }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockEstimate(tx, input.estimate_id);
		if (row === undefined) return NO_ESTIMATE();
		const stale = changed(row, input);
		if (stale !== undefined) return stale;
		const { to } = input;
		if (!canMove(ESTIMATE_EDGES, row.state, to))
			return refuse(
				"invalid_transition",
				`An estimate that is ${row.state.replace("_", " ")} cannot be ${to}.`,
			);
		/* Closed before its message left: it must not go now. */
		if (to !== "accepted") await withdrawMessage(tx, row.messageId);
		const at = deps.clock.now();
		if (to === "accepted" && row.validUntil !== null && row.validUntil < at)
			return refuse(
				"not_allowed",
				"The estimate's last day is over. Make a new version or mark it expired.",
			);
		await move(tx, row, {
			state: to,
			updatedAt: at,
			...(row.state === "awaiting_release" ? { messageId: null } : {}),
			...(to === "approved"
				? { approvedAt: at, approvedBy: OWNER }
				: { closedAt: at }),
		});
		if (to === "accepted" && row.leadId !== null) {
			const won = await advanceLeadInTx(tx, txDeps, row.leadId, "won", "owner");
			if (!won.ok)
				await auditOwner(tx, deps, "lead_not_won", "lead", row.leadId, {
					code: won.error.code,
				});
		}
		if (to === "declined") {
			const told = await recordContactEvent(txDeps, {
				contact_id: row.contactId,
				kind: "declined",
			});
			if (!told.ok) return told;
		}
		await auditOwner(tx, deps, `estimate_${to}`, "estimate", row.id, {
			version: row.version,
			total_minor: row.totalMinor,
		});
		return done({ estimate_id: row.id, state: to });
	});
}

/** The message's own words, for the outbox. */
async function wordsFor(tx: Tx, deps: ServiceDeps, row: Row, channel: Channel) {
	const lines = await readLines(tx, {
		estimate_id: row.id,
		version: row.version,
	});
	const [made] = await tx
		.select({ at: estimateVersions.createdAt })
		.from(estimateVersions)
		.where(
			and(
				eq(estimateVersions.estimateId, row.id),
				eq(estimateVersions.version, row.version),
			),
		);
	const link =
		made === undefined
			? undefined
			: estimateLinkFor(deps, { ...row, versionMadeAt: made.at });
	return estimateMessage({
		link,
		business: deps.config.business.name,
		number: row.number,
		title: row.title,
		amounts: {
			currency: row.currency,
			total_minor: row.totalMinor,
			tax_status: row.taxStatus as TaxStatus,
		},
		valid_until:
			row.validUntil === null ? null : dayWords(deps, row.validUntil),
		lines:
			channel === "email"
				? lines.map((l) => lineWords({ ...l, currency: row.currency }))
				: [],
	});
}

/** quote_sent: functions 8 and 27 count their days from here. */
function recordQuote(
	deps: ServiceDeps,
	row: Row,
	channel: Channel,
): Promise<OwnerResult<{ event_id: string }>> {
	const sent = {
		channel,
		amount_minor: row.totalMinor,
		currency: row.currency,
	};
	if (row.leadId !== null)
		return recordEstimateSent(deps, { ...sent, lead_id: row.leadId });
	if (row.productRequestId !== null)
		return recordProductQuoteSent(deps, {
			...sent,
			product_request_id: row.productRequestId,
		});
	return Promise.resolve(
		refuse(
			"not_allowed",
			"Link the estimate to a lead or a product request first, so that its follow-ups have a place.",
		),
	);
}

const lastDayOver = (deps: ServiceDeps, row: Row) =>
	row.validUntil !== null && row.validUntil < deps.clock.now()
		? refuse("not_allowed", "The estimate's last day is over.")
		: undefined;

/**
 * It has really gone: released by the owner, or the owner sent it. Writes the quote event and
 * the state; the caller undoes everything if it refuses.
 */
export async function estimateSent(
	tx: Tx,
	deps: ServiceDeps,
	row: Row,
	how: { channel: Channel; message_id: string | null; by_owner: boolean },
): Promise<OwnerResult<{ quote_event_id: string }>> {
	if (!canMove(ESTIMATE_EDGES, row.state, "sent"))
		return refuse(
			"invalid_transition",
			`An estimate that is ${row.state.replace("_", " ")} cannot be sent; the owner approves it first.`,
		);
	const over = lastDayOver(deps, row);
	if (over !== undefined) return over;
	const event = await recordQuote(deps, row, how.channel);
	if (!event.ok) return event;
	const at = deps.clock.now();
	await move(tx, row, {
		state: "sent",
		sentAt: at,
		messageId: how.message_id,
		updatedAt: at,
	});
	await auditOwner(tx, deps, "estimate_sent", "estimate", row.id, {
		version: row.version,
		channel: how.channel,
		message_id: how.message_id,
		by_owner: how.by_owner,
		quote_event_id: event.value.event_id,
	});
	return done({ quote_event_id: event.value.event_id });
}

/** The waiting message was dropped: approved again, nothing sent. */
export const estimateTakenBack = (tx: Tx, deps: ServiceDeps, row: Row) =>
	move(tx, row, {
		state: "approved",
		messageId: null,
		updatedAt: deps.clock.now(),
	});

interface EstimateSent {
	readonly estimate_id: string;
	readonly state: string;
	readonly message_id: string | null;
	readonly quote_event_id: string | null;
}

/**
 * By sms or email it goes into the outbox and waits for the owner's release. On paper, in
 * person, or `by_owner`, it is the owner's record that they sent it themselves.
 */
export async function sendEstimate(
	deps: ServiceDeps,
	input: Seen & { channel: Channel; by_owner?: boolean },
): Promise<OwnerResult<EstimateSent>> {
	const { channel } = input;
	const by_owner = input.by_owner === true || !isWritten(channel);
	return undoable<EstimateSent>(deps, async (tx, txDeps, must) => {
		const row = await lockEstimate(tx, input.estimate_id);
		if (row === undefined) return NO_ESTIMATE();
		const stale = changed(row, input);
		if (stale !== undefined) return stale;
		if (by_owner) {
			await withdrawMessage(tx, row.messageId);
			const { quote_event_id } = must(
				await estimateSent(tx, txDeps, row, {
					channel,
					message_id: null,
					by_owner,
				}),
			);
			return done({
				estimate_id: row.id,
				state: "sent",
				message_id: null,
				quote_event_id,
			});
		}
		if (!canMove(ESTIMATE_EDGES, row.state, "awaiting_release"))
			return refuse(
				"invalid_transition",
				row.state === "awaiting_release"
					? "The estimate already waits for the owner's release."
					: `An estimate that is ${row.state} cannot be sent; the owner approves it first.`,
			);
		const problem =
			lastDayOver(deps, row) ??
			(await wouldRefuse(txDeps, (d) => recordQuote(d, row, channel)));
		if (problem !== undefined) return problem;
		const message_id = must(
			await messageToContact(tx, txDeps, {
				contact_id: row.contactId,
				channel,
				template: "estimate",
				key: `office:estimate:${row.id}:v${row.version}`,
				body: await wordsFor(tx, deps, row, channel),
			}),
		);
		await move(tx, row, {
			state: "awaiting_release",
			messageId: message_id,
			updatedAt: deps.clock.now(),
		});
		await auditOwner(tx, deps, "estimate_queued", "estimate", row.id, {
			version: row.version,
			channel,
			message_id,
		});
		return done({
			estimate_id: row.id,
			state: "awaiting_release",
			message_id,
			quote_event_id: null,
		});
	});
}

/** One job for an accepted estimate. */
export async function openJobFromEstimate(
	deps: ServiceDeps,
	input: { estimate_id: string },
): Promise<OwnerResult<{ job_id: string }>> {
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockEstimate(tx, input.estimate_id);
		if (row === undefined) return NO_ESTIMATE();
		if (row.jobId !== null) return done({ job_id: row.jobId });
		if (row.state !== "accepted")
			return refuse(
				"invalid_transition",
				"Only an accepted estimate opens a job.",
			);
		const job = await createJob(txDeps, {
			contact_id: row.contactId,
			...(row.leadId === null ? {} : { lead_id: row.leadId }),
		});
		if (!job.ok) return job;
		await move(tx, row, {
			jobId: job.value.job_id,
			updatedAt: deps.clock.now(),
		});
		await auditOwner(tx, deps, "estimate_job_opened", "estimate", row.id, {
			job_id: job.value.job_id,
		});
		return done(job.value);
	});
}

export async function estimateVersion(
	deps: ServiceDeps,
	estimate_id: string,
	version: number,
) {
	const [row] = await deps.db
		.select()
		.from(estimateVersions)
		.where(
			and(
				eq(estimateVersions.estimateId, estimate_id),
				eq(estimateVersions.version, version),
			),
		);
	return row;
}
