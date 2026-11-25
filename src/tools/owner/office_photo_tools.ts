import { z } from "zod";
import { PHOTO_STAGES } from "../../domain/office/vocabulary.js";
import {
	describePhoto,
	photosOfJob,
	removePhoto,
} from "../../services/office/photos.js";
import { found, outside, settle, uuid } from "./office_common.js";
import { photoRecord } from "./office_records.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** A job's photo log, for the owner's agents. Photos go up on the inspection page only. */

const list = defineOwnerTool({
	name: "job_photos_list",
	scope: "owner",
	description:
		"A job's photos with stage and caption. The photos themselves are seen on the inspection page.",
	args: z.strictObject({ job_id: uuid }),
	effects: () => ["read"],
	summary: () => "list a job's photos",
	async execute(ctx, a) {
		const rows = (await photosOfJob(ctx.deps, a.job_id)).slice(0, 100);
		return found(
			{
				photos: rows.map((p) => ({
					photo_id: p.id,
					stage: p.stage,
					taken_in: p.created_at,
				})),
			},
			rows.map((p) =>
				outside("job_photos.record", p.id, { caption: p.caption }),
			),
		);
	},
});

const describe = defineOwnerTool({
	name: "job_photo_describe",
	scope: "owner",
	description:
		"Change a photo's stage and caption. The owner is asked to approve it.",
	args: z.strictObject({
		photo_id: uuid,
		stage: z.enum(PHOTO_STAGES),
		caption: z.string().max(300),
	}),
	effects: () => ["crm_record"],
	summary: (a) => `describe a job photo as ${a.stage}`,
	record: photoRecord,
	execute: (ctx, a) => settle(describePhoto(ctx.deps, a)),
});

const remove = defineOwnerTool({
	name: "job_photo_remove",
	scope: "owner",
	description:
		"Take a photo out of a job for good. The owner is asked to approve it.",
	args: z.strictObject({ photo_id: uuid }),
	effects: () => ["crm_record"],
	summary: (a) => `remove job photo ${a.photo_id} for good`,
	record: photoRecord,
	execute: (ctx, a) => settle(removePhoto(ctx.deps, a)),
});

export const PHOTO_TOOLS: readonly AnyOwnerTool[] = [list, describe, remove];
