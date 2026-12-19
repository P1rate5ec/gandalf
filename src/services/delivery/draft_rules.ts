import { payLinkHostsOf } from "../../adapters/payments/link_hosts.js";
import type { BusinessConfig } from "../../config/business.js";
import type { Settings } from "../../domain/automations/run/settings.js";
import {
	checkDraft,
	type DraftFlag,
	type DraftRules,
	hostOf,
} from "../../domain/delivery/draft_check.js";
import type { ServiceDeps } from "../deps.js";
import { readSettings } from "../follow_ups/context.js";

/*
 * What the written-draft check (D-179) is told of this business: its website and its numbers from
 * config/business (invariant 2), the hosts allowed there, and the two links the owner set for his
 * automatic messages. A fact that is not configured allows nothing.
 */

/** What may be linked and named whoever the message is for. */
export function businessRules(
	config: BusinessConfig,
	settings: Settings,
): Pick<DraftRules, "hosts" | "numbers"> {
	const { website, handoff, messaging } = config;
	return {
		hosts: [
			website.address,
			...messaging.allowed_link_domains,
			settings.booking_link,
			settings.review_link,
		].filter((one): one is string => typeof one === "string"),
		numbers: [
			website.contact.phone_e164,
			handoff.transfer_target_e164,
			...messaging.business_numbers_e164,
		].filter((one): one is string => typeof one === "string"),
	};
}

export interface DraftSubject {
	readonly body: string;
	/** The person's own numbers: where it goes, and what the contact list has. */
	readonly own_numbers: readonly (string | null | undefined)[];
	readonly carries_document: boolean;
	/**
	 * The invoice pay link this message was made for (invoice_pay_links.message_id), as stored
	 * (FL-410). Its address is read past only when it is on its provider's checkout host.
	 */
	readonly pay_link?: { readonly provider: string; readonly url: string };
}

/** The stored pay-link address, when it is on its provider's own checkout host; else none. */
function trustedPayLink(pay_link: DraftSubject["pay_link"]): string[] {
	if (pay_link === undefined) return [];
	const host = hostOf(pay_link.url);
	return host !== undefined &&
		pay_link.url.startsWith("https://") &&
		payLinkHostsOf(pay_link.provider).includes(host)
		? [pay_link.url]
		: [];
}

/** One message, checked with settings already read. */
export function flagsWith(
	config: BusinessConfig,
	settings: Settings,
	subject: DraftSubject,
): DraftFlag[] {
	const rules = businessRules(config, settings);
	return checkDraft(subject.body, {
		hosts: rules.hosts,
		numbers: [
			...rules.numbers,
			...subject.own_numbers.filter(
				(one): one is string => typeof one === "string",
			),
		],
		carries_document: subject.carries_document,
		trusted_links: trustedPayLink(subject.pay_link),
	});
}

/** One message, with the owner's settings as they are now. */
export async function draftFlags(
	deps: ServiceDeps,
	subject: DraftSubject,
): Promise<DraftFlag[]> {
	return flagsWith(deps.config, await readSettings(deps), subject);
}
