import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import type { BusinessConfig } from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import { createEstimateLinks } from "../services/quotes/links.js";
import { createBookingLinks } from "../services/website/booking_links.js";

/**
 * The services of a process that may reach the follow-up engine. One place, because a message's
 * words hold the booking link: a process without the link key builds other words from the same
 * record, and what another process queued then never goes ("changed_since_queued").
 */
export function serviceDeps(
	db: ServiceDeps["db"],
	config: BusinessConfig,
	/** SITE_LINK_SECRET, the same in every process. Unset: no link is written or accepted. */
	link_secret: string | undefined,
) {
	return {
		db,
		clock: new SystemClock(),
		ids: new RandomIdGenerator(),
		config,
		booking_links: createBookingLinks(config, link_secret || undefined),
		estimate_links: createEstimateLinks(config, link_secret || undefined),
	} satisfies ServiceDeps;
}

const MIN_LINK_SECRET = 32;

/** For the processes that read their settings without `loadEnv`. Names only, never the value. */
export function linkSecretProblem(secret: string | undefined): string[] {
	return !secret || secret.length >= MIN_LINK_SECRET
		? []
		: [`SITE_LINK_SECRET needs at least ${MIN_LINK_SECRET} characters`];
}
