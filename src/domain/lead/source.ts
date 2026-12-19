/*
 * Where a lead came from (migration 0034, D-187). Stored on the lead by the code that made it,
 * never by a model. null on a lead made before the column existed, or by a path that does not say:
 * such a lead is shown as `phone` when it has a call and as unknown otherwise.
 */

/** Marketplaces whose lead-notification emails are parsed (src/domain/lead_email). */
export const MARKETPLACE_SOURCES = [
	"homestars",
	"angi",
	"yelp",
	"thumbtack",
	"houzz",
	"google_lsa",
] as const;
export type MarketplaceSource = (typeof MARKETPLACE_SOURCES)[number];

export const LEAD_SOURCES = [
	"phone",
	"website",
	/** A person's own email, read from Gmail. */
	"email",
	/** A notification email from the business's own website form. */
	"website_form",
	...MARKETPLACE_SOURCES,
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

export const isLeadSource = (value: unknown): value is LeadSource =>
	typeof value === "string" &&
	(LEAD_SOURCES as readonly string[]).includes(value);

const WORDS: Readonly<Record<LeadSource, string>> = {
	phone: "Phone",
	website: "Website",
	email: "Email",
	website_form: "Website form (email)",
	homestars: "HomeStars",
	angi: "Angi",
	yelp: "Yelp",
	thumbtack: "Thumbtack",
	houzz: "Houzz",
	google_lsa: "Google Local Services",
};

/** The stored source, or what an older lead's own record says: a call means the phone. */
export function shownLeadSource(lead: {
	source: string | null;
	call_id: string | null;
}): LeadSource | null {
	if (isLeadSource(lead.source)) return lead.source;
	return lead.call_id === null ? null : "phone";
}

/** Fixed words for a source; "Unknown" when there is none. */
export const leadSourceWords = (source: LeadSource | null): string =>
	source === null ? "Unknown" : WORDS[source];
