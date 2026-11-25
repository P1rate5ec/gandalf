import { eq } from "drizzle-orm";
import type { PhotoStore } from "../../adapters/photo_store/port.js";
import { leadPhotos } from "../../db/schema.js";
import {
	type EmergencyLexicon,
	screenForEmergency,
} from "../../domain/safety/index.js";
import { saveUnverifiedCallerDetails } from "../contacts.js";
import type { ServiceDeps } from "../deps.js";
import { upsertLeadForCall } from "../intake.js";
import { raiseUrgent } from "../urgent.js";
import { keepPhotos } from "./photos.js";
import { draftWebReply, type ReplyBy } from "./replies.js";
import {
	callerDetailsOf,
	fileOnce,
	type VisitorDetails,
	withoutCards,
} from "./submissions.js";

/*
 * The estimate form. The lead is the one the receptionist files (upsertLeadForCall): the visitor's
 * details are unverified, because nobody read them back, and a stated phone number or email never
 * selects somebody else's record (contacts.ts).
 */

export interface EstimateInput extends VisitorDetails {
	readonly submission_key: string;
	readonly reply_by: ReplyBy;
	readonly job_type: string;
	readonly location?: string | undefined;
	readonly timing?: string | undefined;
	readonly details?: string | undefined;
	readonly photos: readonly Buffer[];
}

export interface EstimateFiled {
	readonly inquiry_id: string;
	readonly urgent: boolean;
	readonly photos_kept: number;
	readonly photos_refused: number;
}

export interface EstimateTools {
	readonly photos: PhotoStore;
	readonly lexicon: EmergencyLexicon;
}

export async function fileEstimate(
	deps: ServiceDeps,
	tools: EstimateTools,
	input: EstimateInput,
): Promise<EstimateFiled> {
	const clean = (text: string | undefined) =>
		text === undefined ? undefined : withoutCards(text);
	const words = {
		job_type: withoutCards(input.job_type),
		location_text: clean(input.location),
		timing_text: clean(input.timing),
		details: clean(input.details),
	};
	const urgent = screenForEmergency(
		[input.job_type, input.timing, input.details].join(". "),
		tools.lexicon,
	).is_emergency;
	const { kept, refused } = await keepPhotos(tools.photos, input.photos);
	let created = false;
	try {
		const filed = await fileOnce(
			deps,
			{ provider: "web_form", submission_key: input.submission_key },
			async (tx, txDeps, call_id) => {
				const saved = await saveUnverifiedCallerDetails(
					txDeps,
					call_id,
					callerDetailsOf(input),
				);
				const { job_type, ...rest } = words;
				const lead = await upsertLeadForCall(
					txDeps,
					call_id,
					{
						kind: "construction",
						job_type,
						wants_estimate: true,
						...Object.fromEntries(
							Object.entries(rest).filter(([, v]) => v !== undefined),
						),
					},
					"system",
				);
				// Lengths are checked by the form; a refusal here is a defect, and nothing is stored.
				if (!lead.ok) throw new Error(`estimate: ${lead.error.code}`);
				const { lead_id } = lead.value;
				if (kept.length > 0)
					await tx.insert(leadPhotos).values(
						kept.map((photo) => ({
							id: txDeps.ids.uuid(),
							leadId: lead_id,
							fileName: photo.file_name,
							mediaType: photo.media_type,
							bytes: photo.bytes,
							createdAt: deps.clock.now(),
						})),
					);
				if (urgent)
					await raiseUrgent(txDeps, call_id, {
						body: "The estimate form on the website describes a danger. Read the request and call back first.",
						actor: "system",
					});
				await draftWebReply(txDeps, {
					call_id,
					contact_id: saved?.contact_id ?? null,
					visitor: input,
					reply_by: input.reply_by,
				});
				return {
					kind: "estimate",
					lead_id,
					contact_id: saved?.contact_id,
				};
			},
		);
		created = filed.created;
		const stored =
			filed.inquiry.leadId === null
				? []
				: await deps.db
						.select({ id: leadPhotos.id })
						.from(leadPhotos)
						.where(eq(leadPhotos.leadId, filed.inquiry.leadId));
		return {
			inquiry_id: filed.inquiry.id,
			urgent,
			photos_kept: stored.length,
			photos_refused: refused,
		};
	} finally {
		// Not filed, or filed before: these files belong to nothing.
		if (!created)
			for (const photo of kept) await tools.photos.remove(photo.file_name);
	}
}
