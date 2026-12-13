import { minorToDecimal } from "../pricing/currency_units.js";

/*
 * The words Gandalf prepares from a connection (D-157), made by code from records and configured
 * business facts, never by a model: a reply to a new email inquiry, a reminder for an overdue
 * QuickBooks invoice, and a visit for the owner's calendar. Each comes with the exact text a yes
 * covers (the payload, whose SHA-256 the approval keeps). Header values are one line, so nothing
 * received can add a header to a draft.
 */

/** One line, no control characters, bounded. */
export function oneLine(text: string, max = 200): string {
	return text
		.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

const ADDRESS =
	/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/;

/** A plain address, lower case, or undefined when it is not one. */
export function plainAddress(text: string): string | undefined {
	const value = text.trim().toLowerCase();
	return value.length <= 254 && ADDRESS.test(value) ? value : undefined;
}

/** `Jane Doe <jane@example.com>` -> name and address; a bare address has no name. */
export function parseFrom(
	header: string,
): { name: string | null; address: string } | undefined {
	const angled = /^(.*)<([^<>]+)>\s*$/.exec(header.trim());
	const address = plainAddress(angled ? (angled[2] ?? "") : header);
	if (address === undefined) return undefined;
	const raw = angled
		? oneLine((angled[1] ?? "").replace(/^"|"$/g, ""), 80)
		: "";
	const name = raw.replace(/^"|"$/g, "").trim();
	return {
		name: name === "" || plainAddress(name) !== undefined ? null : name,
		address,
	};
}

const firstName = (name: string | null): string | null => {
	const first = name?.trim().split(/\s+/)[0];
	return first === undefined || first === "" ? null : first;
};

/** "Re: <subject>" once, never "Re: Re:". */
export function replySubject(subject: string): string {
	const one = oneLine(subject, 180);
	if (one === "") return "Re: your message";
	return /^re:/i.test(one) ? one : `Re: ${one}`;
}

export interface ReplyDraft {
	readonly to: string;
	readonly subject: string;
	readonly body: string;
	readonly payload: string;
}

/** The thank-you reply to a new inquiry: it promises only a follow-up (business facts are data). */
export function inquiryReply(input: {
	readonly to: string;
	readonly name: string | null;
	readonly subject: string;
	readonly business_name: string | null;
}): ReplyDraft {
	const first = firstName(input.name);
	const subject = replySubject(input.subject);
	const business =
		input.business_name === null ? null : oneLine(input.business_name, 80);
	const body = [
		first === null ? "Hello," : `Hi ${first},`,
		"",
		`Thank you for your message. We have it, and ${business ?? "we"} will get back to you soon.`,
		...(business === null ? [] : ["", business]),
	].join("\n");
	return {
		to: input.to,
		subject,
		body,
		payload: draftPayload("reply", input.to, subject, body),
	};
}

export function amountText(minor: number, currency: string): string {
	const words = minorToDecimal(minor, currency);
	return words === undefined
		? `${currency} ${minor} (minor units)`
		: `${currency} ${words}`;
}

/** The overdue reminder for one QuickBooks invoice. */
export function invoiceReminder(input: {
	readonly to: string;
	readonly customer: string | null;
	readonly number: string | null;
	readonly balance_minor: number;
	readonly currency: string;
	readonly due_on: string;
	readonly business_name: string | null;
}): ReplyDraft {
	const number = input.number === null ? null : oneLine(input.number, 30);
	const customer = input.customer === null ? null : oneLine(input.customer, 80);
	const business =
		input.business_name === null ? null : oneLine(input.business_name, 80);
	const subject =
		number === null
			? "Reminder: an open invoice"
			: `Reminder: invoice ${number}`;
	const body = [
		customer === null ? "Hello," : `Hello ${customer},`,
		"",
		`This is a friendly reminder that ${number === null ? "an invoice" : `invoice ${number}`} was due on ${input.due_on}, and ${amountText(input.balance_minor, input.currency)} is still open.`,
		"",
		"If you have already paid, thank you, and please ignore this note.",
		...(business === null ? [] : ["", business]),
	].join("\n");
	return {
		to: input.to,
		subject,
		body,
		payload: draftPayload("reminder", input.to, subject, body),
	};
}

/** What a yes on a Gmail draft covers: where it goes, the subject and every word. */
export function draftPayload(
	kind: "reply" | "reminder",
	to: string,
	subject: string,
	body: string,
): string {
	return [
		`Put this ${kind} in your Gmail drafts. It is not sent: you send it from Gmail.`,
		`To: ${to}`,
		`Subject: ${subject}`,
		"",
		body,
	].join("\n");
}

export interface VisitEvent {
	readonly summary: string;
	readonly description: string;
	readonly location: string | null;
	readonly payload: string;
}

/** A visit for the owner's calendar; `full` adds the purpose and the address (website.calendar_details). */
export function visitEvent(input: {
	readonly calendar: string;
	readonly name: string | null;
	readonly purpose: string;
	readonly address: string | null;
	readonly starts_at: Date;
	readonly ends_at: Date;
	readonly timezone: string;
	readonly details: "full" | "first_name_and_area";
}): VisitEvent {
	const who =
		input.details === "full"
			? input.name === null
				? null
				: oneLine(input.name, 80)
			: firstName(input.name);
	const summary = `Visit${who === null ? "" : `: ${who}`}`;
	const description =
		input.details === "full"
			? oneLine(input.purpose, 300)
			: "Booked through Gandalf.";
	const location =
		input.details === "full" && input.address !== null
			? oneLine(input.address, 200)
			: null;
	const payload = visitPayload({
		calendar: input.calendar,
		summary,
		description,
		location,
		starts_at: input.starts_at,
		ends_at: input.ends_at,
		timezone: input.timezone,
	});
	return { summary, description, location, payload };
}

/**
 * What a yes on a calendar visit covers: the calendar's name, when (in the business timezone),
 * the title, the details and the place. Built from the stored target again when the owner says
 * yes, so the event made is exactly the words shown (review F-3, D-161).
 */
export function visitPayload(input: {
	readonly calendar: string;
	readonly summary: string;
	readonly description: string;
	readonly location: string | null;
	readonly starts_at: Date;
	readonly ends_at: Date;
	readonly timezone: string;
}): string {
	const local = (at: Date) =>
		new Intl.DateTimeFormat("en-CA", {
			timeZone: input.timezone,
			dateStyle: "full",
			timeStyle: "short",
		}).format(at);
	return [
		`Add this visit to your Google Calendar "${oneLine(input.calendar, 100)}".`,
		`When: ${local(input.starts_at)} to ${local(input.ends_at)} (${input.timezone})`,
		`Title: ${input.summary}`,
		`Details: ${input.description}`,
		...(input.location === null ? [] : [`Where: ${input.location}`]),
	].join("\n");
}
