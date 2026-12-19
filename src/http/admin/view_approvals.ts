import {
	CANNOT_APPROVE,
	cardlessPair,
	holdsCardNumber,
	mayBeCardAddress,
	mayHoldCard,
	NOT_SHOWN,
	withoutCardNumbers,
} from "../../domain/delivery/card_address.js";
import { flagsSeen } from "../../domain/delivery/draft_check.js";
import { shownDeliveryWords } from "../../domain/delivery/shown_words.js";
import {
	type Running,
	type Sending,
	sendingWords,
} from "../../domain/heartbeat/words.js";
import type { Deliveries } from "../../services/delivery/shown.js";
import type {
	ApprovalItem,
	Approvals,
	CampaignItem,
	FollowUpItem,
	MessageItem,
	WaitingWords,
} from "../../services/office/approvals_types.js";
import type { Answered } from "../../services/office/lately.js";
import type { DocumentShown } from "../../services/office/release.js";
import { documentField } from "./approval_actions.js";
import {
	block,
	col,
	label,
	links,
	note,
	pagehead,
	pill,
	said,
	table,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { deliveryPill } from "./view_delivery.js";
import { buttonForm } from "./view_functions.js";

/*
 * What waits for the owner's yes, all of it on one page. Each card shows everything a yes would
 * cover: the exact words, the whole address, the document, who else it goes to. A card number is
 * never shown (invariant 6, m-1): an address that may be one is D-116's line, one in the words or
 * the name is the mark, and such a card offers no Approve and no Change, only Decline.
 */

const TITLE = "Approvals";
const FROM = { from: "approvals" } as const;

/** Beside every Approve: what is known of sending. The foot of the page says the same. */
const LINES: Readonly<Record<Sending, string>> = {
	off: `${sendingWords("off")}. It may go out later if sending is turned on.`,
	on: `${sendingWords("on")}. This may go out.`,
	not_known: sendingWords("not_known"),
};
/** A message whose words alone may hold a card number (FL-340): new words, then a yes. */
const MEND_WORDS =
	"Its words may hold a card number, so they are not shown and it cannot be approved as it is. Write new words, or decline it.";
/** Over the empty box of such a message. */
const OLD_WORDS_HIDDEN =
	"The words it had may hold a card number, so they are not shown here. Write the message anew; your words are checked again before you can approve it.";
/** A visit's own message is made again by the program when the visit moves. */
const VISIT =
	"If the visit moves, this message is withdrawn and a new one is made, without your words.";

type Fact = readonly [called: string, shown: SafeHtml | string | number];

interface Shown {
	readonly title: SafeHtml | string;
	readonly facts: readonly Fact[];
	/** What it needs to say over the buttons. */
	readonly notes?: readonly string[];
	/** Buttons and links, or the link alone to where it is answered. */
	readonly answers: SafeHtml;
	/** A yes can be given here. */
	readonly yes: boolean;
}

const facts = (rows: readonly Fact[]): SafeHtml =>
	html`<dl class="facts">${rows.map(([called, shown]) => html`<dt>${called}</dt><dd>${shown}</dd>`)}</dl>`;

/** The places that have a page of one document; a purchase request is on its supplier's. */
const DOCUMENT_PATH: Readonly<Record<DocumentShown["kind"], string | null>> = {
	estimate: "/estimates",
	change_order: "/change-orders",
	invoice: "/invoices",
	purchase_request: null,
};

function documentShown(seen: DocumentShown, fmt: Formatter): SafeHtml {
	const path = DOCUMENT_PATH[seen.kind];
	const name = `${label(seen.kind)} ${seen.number}${seen.version > 1 ? `, version ${seen.version}` : ""}`;
	const total =
		seen.total_minor === null
			? ""
			: `, ${fmt.money(seen.total_minor, seen.currency)}`;
	return html`<a href="${path === null ? "/suppliers" : `${path}/${seen.id}`}">${name}</a>${total}`;
}

const person = (name: string | null, contact_id: string | null): Fact[] =>
	contact_id === null && name === null
		? []
		: [
				[
					"Person",
					contact_id === null
						? said(name)
						: html`<a href="/contacts/${contact_id}">${name === null ? "No name" : said(name)}</a>`,
				],
			];

const ask = (
	path: string,
	shown: string,
	fields: Readonly<Record<string, string>>,
): SafeHtml =>
	buttonForm(
		`/approvals/${path}`,
		shown,
		{ ...fields, ...FROM },
		shown === "Approve" ? "primary" : "",
	);

/** Its words alone may hold a card number: new words can mend it (FL-340). */
const wordsCanMend = (message: {
	readonly to: string | null;
	readonly recipient_name: string | null;
}): boolean =>
	!mayBeCardAddress(message.to) &&
	!holdsCardNumber(message.recipient_name, null);

/** Why the written-draft check stops it (D-179), over the buttons. */
const FLAGGED =
	"Look before you approve: the written-draft check found something in these words.";

function message(item: MessageItem, fmt: Formatter): Shown {
	const fields = {
		id: item.id,
		content_sha256: item.content_sha256,
		document: documentField(item.document),
	};
	// D-179: the yes says which of the written-draft check's findings it was shown.
	const yesFields = { ...fields, flags_seen: flagsSeen(item.flags) };
	const card = mayHoldCard({
		address: item.to,
		name: item.recipient_name,
		words: item.body,
	});
	const change =
		item.document === null && (!card || wordsCanMend(item))
			? html`<a class="btn" href="/approvals/message/${item.id}">${card ? "Write new words" : "Change"}</a>`
			: "";
	const shown = cardlessPair(item.recipient_name, item.body);
	return {
		title: label(item.template),
		facts: [
			["By", label(item.channel)],
			["To", addressShown(item)],
			...person(shown.name, item.contact_id),
			...(item.document === null
				? []
				: [["Goes with", documentShown(item.document, fmt)] as const]),
			["Words", said(shown.words)],
		],
		notes: [
			...(item.about_visit && item.document === null ? [VISIT] : []),
			...(card
				? [
						wordsCanMend(item) && item.document === null
							? MEND_WORDS
							: CANNOT_APPROVE,
					]
				: []),
			...(card || item.flags.length === 0
				? []
				: [FLAGGED, ...item.flags.map((flag) => flag.why)]),
		],
		answers: html`${card ? "" : ask("message/approve", "Approve", yesFields)}${ask("message/drop", "Decline", fields)}${change}`,
		yes: !card,
	};
}

function followUp(item: FollowUpItem): Shown {
	const card = mayHoldCard({
		address: item.to,
		name: item.recipient_name,
		words: item.body,
	});
	const yes = item.can_approve && item.payload_sha256 !== null && !card;
	const shown = cardlessPair(item.recipient_name, item.body);
	return {
		title: label(item.trigger_id),
		facts: [
			["By", label(item.channel)],
			["To", addressShown(item)],
			...person(shown.name, item.contact_id),
			[
				"Words",
				shown.words === null ? "Cannot be made now" : said(shown.words),
			],
		],
		notes: yes
			? []
			: card
				? [CANNOT_APPROVE]
				: [
						item.body === null
							? "It cannot be made as it stands, so it cannot go."
							: item.shown_sha256 === item.payload_sha256
								? "Its last moment has passed, so it cannot go."
								: "Its words have changed since it was prepared, so it cannot go.",
					],
		answers: html`${
			yes
				? ask("follow-up/approve", "Approve", {
						id: item.id,
						payload_sha256: item.payload_sha256 ?? "",
					})
				: ""
		}${ask("follow-up/decline", "Decline", {
			id: item.id,
			payload_sha256: item.shown_sha256 ?? "none",
		})}`,
		yes,
	};
}

/** A campaign's words or names that hold a card number (m-1): shown as the mark, no yes. */
const campaignHoldsCard = (item: CampaignItem): boolean =>
	[
		item.subject,
		...item.first_names,
		...item.templates.map((t) => t.body),
	].some((text) => holdsCardNumber(text, null));

function campaign(item: CampaignItem): Shown {
	const fields = { id: item.id, content_sha256: item.content_sha256 };
	const card = campaignHoldsCard(item);
	const more = item.audience_count - item.first_names.length;
	const people =
		item.audience_count === 1 ? "1 person" : `${item.audience_count} people`;
	return {
		title: label(item.trigger_id),
		facts: [
			...(item.subject === null
				? []
				: [["About", said(withoutCardNumbers(item.subject))] as const]),
			[
				"To",
				html`${people}: ${item.first_names.map((name, i) => html`${i === 0 ? "" : ", "}${said(withoutCardNumbers(name))}`)}${more > 0 ? ` and ${more} more` : ""}`,
			],
			...item.templates.map(
				(one) =>
					[
						`Words, ${label(one.channel).toLowerCase()}`,
						said(withoutCardNumbers(one.body)),
					] as const,
			),
		],
		notes: card ? [CANNOT_APPROVE] : [],
		answers: html`${card ? "" : ask("campaign/approve", "Approve", fields)}${ask("campaign/cancel", "Decline", fields)}`,
		yes: !card,
	};
}

const elsewhere = (href: string, shown: string): SafeHtml =>
	html`<a class="btn" href="${href}">${shown}</a>`;

function shown(item: ApprovalItem, fmt: Formatter): Shown {
	switch (item.kind) {
		case "message":
			return message(item, fmt);
		case "follow_up":
			return followUp(item);
		case "campaign":
			return campaign(item);
		case "buyer_request":
			return {
				title: "A buyer asks",
				facts: [
					["Product", said(withoutCardNumbers(item.product))],
					["Asks for", label(item.asks_for)],
					["How many", item.quantity],
					...(item.unit_price_minor === null
						? []
						: [
								[
									"Price each",
									fmt.money(item.unit_price_minor, item.currency),
								] as const,
							]),
				],
				answers: elsewhere("/resale", "Answer it on the resale desk"),
				yes: false,
			};
		case "proposed_fact":
			return {
				title: "A new fact about the business",
				facts: [["Words", said(withoutCardNumbers(item.words))]],
				answers: elsewhere("/unanswered", "See where it is confirmed"),
				yes: false,
			};
		case "assistant":
			return {
				title: "Your assistant asks",
				facts: [["To do", said(withoutCardNumbers(item.summary))]],
				answers: elsewhere("/assistant", "Answer it with your assistant"),
				yes: false,
			};
	}
}

/** What becomes of it without an answer, with its time. */
function ifNothing(item: ApprovalItem, fmt: Formatter): SafeHtml | string {
	if (item.expires_at === null) return item.if_nothing;
	const at = fmt.time(item.expires_at);
	return item.kind === "follow_up"
		? html`${item.if_nothing} Too late after: ${at}`
		: html`It lapses at: ${at}`;
}

function card(item: ApprovalItem, fmt: Formatter, sending: Sending): SafeHtml {
	const { title, facts: rows, notes = [], answers, yes } = shown(item, fmt);
	const over = [
		...notes,
		...(item.assistant_asks
			? ["Your assistant is asking about this too."]
			: []),
	];
	return html`<li class="desk-card"><p><b>${title}</b></p>${facts([
		...rows,
		["Waiting since", fmt.time(item.created_at)],
		["If you do nothing", ifNothing(item, fmt)],
	])}${over.map((line) => html`<p class="hint">${line}</p>`)}<div class="desk-actions">${answers}</div>${yes ? html`<p class="hint">${LINES[sending]}</p>` : ""}</li>`;
}

const GROUPS = [
	[0, "With money"],
	[1, "Messages and facts"],
	[2, "Your assistant"],
] as const;

function waiting(list: Approvals, fmt: Formatter, sending: Sending): SafeHtml {
	if (list.items.length === 0)
		// Over a source that could not be read nothing is said of what waits.
		return list.failed.length > 0
			? html``
			: html`<p class="lede">There is nothing for you to answer.</p>`;
	return html`${GROUPS.map(([group, title]) => {
		const items = list.items.filter((item) => item.group === group);
		return items.length === 0
			? ""
			: block(
					title,
					html`<ul class="desk-list">${items.map((item) => card(item, fmt, sending))}</ul>`,
				);
	})}`;
}

/** What became of one that was answered. A no is never "Prepared": it goes nowhere. */
function became(row: Answered, deliveries: Deliveries): SafeHtml {
	if (!row.yes) return pill("Declined", "neutral");
	const { key } = row;
	if (key === null) {
		// "Sent" is the delivery record's word, never the queue's: with no record, "Prepared".
		if (row.status === "sent")
			return pill(shownDeliveryWords(undefined), "flag");
		return pill(
			row.status === "queued" ? "Waiting to go" : label(row.status),
			"neutral",
		);
	}
	return row.status === "cancelled" &&
		deliveries !== "unreadable" &&
		!deliveries.has(key)
		? pill("Taken back", "neutral")
		: deliveryPill(deliveries, key);
}

export interface Lately {
	readonly rows: readonly Answered[] | "unreadable";
	readonly deliveries: Deliveries;
}

function lately({ rows, deliveries }: Lately, fmt: Formatter): SafeHtml {
	if (rows === "unreadable")
		return note("Could not load what was lately answered");
	if (rows.length === 0) return html``;
	return block(
		"Lately answered",
		table(
			"Lately answered",
			[
				col("When", "time"),
				col("What", "label"),
				col("To", "contact"),
				col("Answer", "label"),
				col("Delivery", "status"),
			],
			rows.map((row) => ({
				cells: [
					fmt.time(row.at),
					label(row.what),
					// An address, or an automatic message's person: neither shows a card (m-1).
					addressShown(row),
					row.yes ? "Yes" : "No",
					became(row, deliveries),
				],
			})),
		),
	);
}

export interface Notice {
	readonly words: string;
	/** The estimate that took its message back. */
	readonly estimate_id?: string | undefined;
}

export function approvalsPage(
	view: {
		readonly list: Approvals;
		readonly running: Running;
		readonly lately: Lately;
		/** Why an answer moved nothing: the list is shown again under it. */
		readonly notice?: Notice | undefined;
	},
	fmt: Formatter,
): SafeHtml {
	const { list, running, notice } = view;
	return page({
		title: TITLE,
		active: "/approvals",
		fmt,
		sending: running.sending,
		body: html`${pagehead({
			title: TITLE,
			lede: "Each yes covers exactly what you see beside it, once.",
		})}${
			notice === undefined
				? ""
				: note(
						html`${notice.words}${notice.estimate_id === undefined ? "" : html` <a href="/estimates/${notice.estimate_id}">Open the estimate</a>`}`,
					)
		}${list.failed.map((name) => note(`Could not load ${name}`))}${list.may_be_more ? note("There may be more than is shown here. Answer some, then look again.", "neutral") : ""}${waiting(list, fmt, running.sending)}${lately(view.lately, fmt)}`,
	});
}

/** The owner's own words for one message. */
export function changePage(
	message: WaitingWords,
	about_visit: boolean,
	running: Running,
	fmt: Formatter,
): SafeHtml {
	const title = "Change the words";
	const card = mayHoldCard({
		address: message.to,
		name: message.recipient_name,
		words: message.body,
	});
	// m-1: a box never holds a card number. An address or a name that may hold one is not mended
	// by words; words that may hold one get an empty box and are never shown (FL-340).
	if (card && !wordsCanMend(message))
		return page({
			title,
			active: "/approvals",
			detail: true,
			fmt,
			sending: running.sending,
			body: html`${pagehead({ title, lede: CANNOT_APPROVE })}${links(["/approvals", "Back to the approvals"])}`,
		});
	// The contact's stored name as shown (a card number in it is the mark), else the address.
	const { name } = cardlessPair(message.recipient_name, message.body);
	return page({
		title,
		active: "/approvals",
		detail: true,
		fmt,
		sending: running.sending,
		body: html`${pagehead({
			title,
			lede: html`${label(message.channel)} to ${said(name ?? message.to)}. It waits for your yes with the new words.`,
		})}${card ? note(OLD_WORDS_HIDDEN, "neutral") : ""}${about_visit ? note(VISIT, "neutral") : ""}<form class="desk-card desk-form" method="post" action="/approvals/message/change">${[
			["id", message.id] as const,
			["content_sha256", message.content_sha256] as const,
			["from", FROM.from] as const,
		].map(
			([name, value]) =>
				html`<input type="hidden" name="${name}" value="${value}">`,
		)}<label class="field"><span>Words</span><textarea name="body" rows="10" cols="60">${card ? "" : message.body}</textarea></label><button type="submit" class="btn-primary">Keep these words</button></form>${links(["/approvals", "Back without a change"])}`,
	});
}

/*
 * An address as it was stored, set apart as somebody's words, or, where it may be a card number,
 * the page's own words saying it is not shown (m-1). Those words are the page's, so they stay out
 * of `said` and the words check reads them. A name with a card number inside keeps the rest.
 */
function addressShown(item: { to: string | null }): SafeHtml | string {
	return item.to !== null && mayBeCardAddress(item.to)
		? NOT_SHOWN
		: said(withoutCardNumbers(item.to));
}
