import type { ServiceDeps } from "../deps.js";
import { linkUntil } from "../quotes/links.js";

/* Lane quotes (D-166): the owner's side writes an estimate's customer link. */

/** The link the customer opens for this estimate's current version, while it is out with them. */
export function estimateLinkFor(
	deps: ServiceDeps,
	row: {
		id: string;
		version: number;
		validUntil: Date | null;
		versionMadeAt: Date;
	},
): string | undefined {
	return deps.estimate_links?.linkFor(
		row.id,
		row.version,
		linkUntil(deps.config, row.versionMadeAt, row.validUntil),
	);
}
