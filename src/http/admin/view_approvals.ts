import {
	boxKeepsDigits,
	CANNOT_APPROVE,
	CANNOT_APPROVE_CAMPAIGN,
	CANNOT_APPROVE_WORDS,
	cardlessPair,
	holdsCardNumber,
	mayBeCardAddress,
	NOT_SHOWN,
	withoutCardNumbers,
} from "../../domain/delivery/card_address.js";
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
 * cover: the exact words, the whole address, the document, who else it goes to. An address that may
 * be a card number is not shown, and then there is no yes to give here.
 */

const TITLE = "Approvals";
const FROM = { from: "approvals" } as const;

/** Beside every Approve: what is known of sending. The foot of the page says the same. */
const LINES: Readonly<Record<Sending, string>> = {
	off: `${sendingWords("off")}. It may go out later if sending is turned on.`,
	on: `${sendingWords("on")}. This may go out.`,
	not_known: sendingWords("not_known"),
};
/** Over the change-words box when the stored words hold a card number. */
const CARD_IN_WORDS =
	"A card number in these words is not shown, and it is not kept if you save them.";
/** The same when a mark may stand for ordinary numbers (FL-180): saving keeps those as they are. */
const KEPT_IN_WORDS =
	"Numbers in these words that may be a card number are not shown. Saving keeps them as they are, so this cannot be approved until you take out the mark they stand behind and write what should be there.";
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

/**
 * The words and the name as the page shows them: a card number in them, or split between them, is
 * the safety checks' mark. `refused`: why no yes is taken for it, if none is.
 */
function cardless<
	T extends {
		to: string | null;
		body: string | null;
		recipient_name: string | null;
	},
>(item: T) {
	const shown = cardlessPair(item.recipient_name, item.body);
	return {
		body: shown.words,
		recipient_name: shown.name,
		hidden: mayBeCardAddress(item.to),
		refused: mayBeCardAddress(item.to)
			? CANNOT_APPROVE
			: holdsCardNumber(item.recipient_name, item.body)
				? CANNOT_APPROVE_WORDS
				: undefined,
	};
}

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

function message(item: MessageItem, fmt: Formatter): Shown {
	const shown = cardless(item);
	const { hidden, refused } = shown;
	const fields = {
		id: item.id,
		content_sha256: item.content_sha256,
		document: documentField(item.document),
	};
	const change =
		item.document === null
			? html`<a class="btn" href="/approvals/message/${item.id}">Change</a>`
			: "";
	return {
		title: label(item.template),
		facts: [
			["By", label(item.channel)],
			["To", hidden ? NOT_SHOWN : said(item.to)],
			...person(shown.recipient_name, item.contact_id),
			...(item.document === null
				? []
				: [["Goes with", documentShown(item.document, fmt)] as const]),
			["Words", said(shown.body)],
		],
		notes: [
			...(refused === undefined ? [] : [refused]),
			...(item.about_visit && item.document === null ? [VISIT] : []),
		],
		answers: html`${refused === undefined ? ask("message/approve", "Approve", fields) : ""}${ask("message/drop", "Decline", fields)}${change}`,
		yes: refused === undefined,
	};
}

function followUp(item: FollowUpItem): Shown {
	const shown = cardless(item);
	const { hidden, refused } = shown;
	const yes =
		refused === undefined && item.can_approve && item.payload_sha256 !== null;
	return {
		title: label(item.trigger_id),
		facts: [
			["By", label(item.channel)],
			["To", hidden ? NOT_SHOWN : said(item.to)],
			...person(shown.recipient_name, item.contact_id),
			["Words", shown.body === null ? "Cannot be made now" : said(shown.body)],
		],
		notes: yes
			? []
			: refused !== undefined
				? [refused]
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

function campaign(item: CampaignItem): Shown {
	const fields = { id: item.id, content_sha256: item.content_sha256 };
	const more = item.audience_count - item.first_names.length;
	const people =
		item.audience_count === 1 ? "1 person" : `${item.audience_count} people`;
	return {
		title: label(item.trigger_id),
		facts: [
			...(item.subject === null
				? []
				: [["About", said(item.subject)] as const]),
			[
				"To",
				html`${people}: ${item.first_names.map((name, i) => html`${i === 0 ? "" : ", "}${said(name)}`)}${more > 0 ? ` and ${more} more` : ""}`,
			],
			...item.templates.map(
				(one) =>
					[
						`Words, ${label(one.channel).toLowerCase()}`,
						said(one.body),
					] as const,
			),
		],
		...(item.can_approve ? {} : { notes: [CANNOT_APPROVE_CAMPAIGN] }),
		answers: html`${item.can_approve ? ask("campaign/approve", "Approve", fields) : ""}${ask("campaign/cancel", "Decline", fields)}`,
		yes: item.can_approve,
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
					["Product", said(item.product)],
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
				facts: [["Words", said(item.words)]],
				answers: elsewhere("/unanswered", "See where it is confirmed"),
				yes: false,
			};
		case "assistant":
			return {
				title: "Your assistant asks",
				facts: [["To do", said(item.summary)]],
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
			// Invariant 6: a follow-up's person name as stored may hold a card number.
			rows
				.map((one) => ({ ...one, to: withoutCardNumbers(one.to) }))
				.map((row) => ({
					cells: [
						fmt.time(row.at),
						label(row.what),
						said(row.to),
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
	// A card number in the stored words or the name, or split between them, is never served, not
	// even in the box: the mark stands in its place. Saving keeps the mark for a card number, and
	// the stored digits for numbers that may be ordinary ones (invariant 7); new words with a card
	// number are refused anyway.
	const { name, words } = cardlessPair(message.recipient_name, message.body);
	const whom =
		name !== null
			? said(name)
			: mayBeCardAddress(message.to)
				? NOT_SHOWN
				: said(message.to);
	return page({
		title,
		active: "/approvals",
		detail: true,
		fmt,
		sending: running.sending,
		body: html`${pagehead({
			title,
			lede: html`${label(message.channel)} to ${whom}. It waits for your yes with the new words.`,
		})}${about_visit ? note(VISIT, "neutral") : ""}${words === message.body ? "" : note(boxKeepsDigits(message.recipient_name, message.body) ? KEPT_IN_WORDS : CARD_IN_WORDS, "neutral")}<form class="desk-card desk-form" method="post" action="/approvals/message/change">${[
			["id", message.id] as const,
			["content_sha256", message.content_sha256] as const,
			["from", FROM.from] as const,
		].map(
			([name, value]) =>
				html`<input type="hidden" name="${name}" value="${value}">`,
		)}<label class="field"><span>Words</span><textarea name="body" rows="10" cols="60">${words}</textarea></label><button type="submit" class="btn-primary">Keep these words</button></form>${links(["/approvals", "Back without a change"])}`,
	});
}
