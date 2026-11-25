import type { PhotoStore } from "../adapters/photos/port.js";
import type { ServiceDeps } from "../services/deps.js";
import { sweepRemovedPhotos } from "../services/office/photos.js";

/** Deletes the files of removed job photos and says how many. Counts only, no names. */
export async function photoLine(
	ctx: {
		readonly deps: ServiceDeps;
		readonly job_photos?: PhotoStore;
		stdout(text: string): void;
		stderr(text: string): void;
	},
	command: string,
): Promise<void> {
	if (ctx.job_photos === undefined) return;
	const { deleted, failed } = await sweepRemovedPhotos(
		ctx.deps,
		ctx.job_photos,
	);
	if (deleted > 0)
		ctx.stdout(`${command}: deleted ${deleted} job photo file(s).\n`);
	if (failed > 0)
		ctx.stderr(
			`${command}: warning: ${failed} job photo file(s) could not be deleted; run it again.\n`,
		);
}
