import type { ServiceDeps } from "../services/deps.js";
import { draftStyler } from "../services/owner/style.js";

/**
 * The owner's side's service dependencies: the shared ones, with his writing style for the drafts
 * code writes (D-155, services/style_hook.ts). Only owner-side start-up code calls this; the public
 * processes (brain, site, carrier, deliver, clock) never do, so their drafts are never styled.
 */
export function withOwnerStyle<T extends ServiceDeps>(deps: T): T {
	return { ...deps, style_drafts: draftStyler };
}
