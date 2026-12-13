import {
	listContactRows,
	listLeadRows,
	listOffers,
} from "../../services/inspection.js";
import { listJobs } from "../../services/office/job_views.js";
import type { PageContext } from "./pages.js";

/**
 * What the new-estimate and new-invoice forms offer to choose from, by name: the owner picks a
 * customer, a lead, a product request or a job from a list instead of typing its id. The values
 * are the same ids the forms always sent, so the services check them exactly as before. Each list
 * is bounded by its service's own limit. Deleted contacts are not offered.
 */

export type Choice = readonly [value: string, shown: string];

export interface DocChoices {
	readonly contacts: readonly Choice[];
	readonly leads: readonly Choice[];
	readonly requests: readonly Choice[];
	readonly jobs: readonly Choice[];
	/** The customer to start with (a contact page's "New estimate"), only if it is one offered. */
	readonly contact: string | undefined;
}

const NO_NAME = "No name on file";

/** One line of a choice: a record's own words cut short, so a long one cannot fill the list. */
const short = (words: string | null | undefined, fallback: string): string => {
	const t = (words ?? "").replace(/\s+/g, " ").trim();
	if (t === "") return fallback;
	return t.length > 60 ? `${t.slice(0, 59)}…` : t;
};

export async function docChoices(
	ctx: PageContext,
	wanted?: string,
): Promise<DocChoices> {
	const [contactRows, leadRows, offers, jobRows] = await Promise.all([
		listContactRows(ctx.services),
		listLeadRows(ctx.services),
		listOffers(ctx.services),
		listJobs(ctx.services),
	]);
	const contacts: Choice[] = contactRows
		.filter((c) => !c.is_deleted)
		.map((c) => [
			c.id,
			`${short(c.full_name, NO_NAME)}${c.phone_e164 === null ? "" : `, ends ${c.phone_e164.slice(-4)}`}`,
		]);
	const leads: Choice[] = leadRows.map((l) => [
		l.id,
		`${short(l.contact_name, NO_NAME)}: ${short(l.job_type, l.kind)}`,
	]);
	const requests: Choice[] = offers.requests.map((r) => [
		r.id,
		`${short(r.product_name, "A product")}, ${r.quantity}`,
	]);
	const jobs: Choice[] = jobRows.map((j) => [
		j.id,
		`${short(j.estimate?.title, "A job")} for ${short(j.contact_name, NO_NAME)}`,
	]);
	return {
		contacts,
		leads,
		requests,
		jobs,
		contact: contacts.some(([id]) => id === wanted) ? wanted : undefined,
	};
}

/** A list that may be left out: "None" first, chosen until the owner picks another. */
export const withNone = (choices: readonly Choice[]): readonly Choice[] => [
	["", "None"],
	...choices,
];
