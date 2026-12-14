// The estimate builder (contract section "quotes", D-166). The phone never adds anything up: every
// total comes from the computer's pricing. Draft-for-me proposes lines from the price book only;
// anything else comes back as a line that needs a price, never a guessed one.

import type { Money } from "./types";

export type TaxClass = "standard" | "exempt";

/** A line as the builder sends it. A price book line names its code and carries no price. */
export type BuilderLine = {
	item_code: string | null;
	description: string;
	quantity: string;
	unit: string;
	unit_price_minor: number | null;
	/** Basis points: 1250 is 12.5 percent. */
	markup_bps: number;
	tax_class: TaxClass;
};

/** A line the computer proposes (from a template, an estimate or the drafting help). */
export type DraftLine = BuilderLine & {
	/** Today's price book price, for a price book line. */
	book_price: Money | null;
	status: "priced" | "needs_price";
	note: string | null;
};

export type PriceBookItem = { code: string; description: string; unit: string; price: Money; tax_class: TaxClass };

export type PricedLine = { description: string; unit: string; quantity: string; unit_price: Money; markup_bps: number; amount: Money };

export type Priced = {
	lines: PricedLine[];
	subtotal: Money;
	tax_status: "unknown" | "included" | "added";
	tax: Money | null;
	total: Money;
};

export type QuoteSubjects = {
	leads: { id: string; job_type: string | null; status: string }[];
	jobs: { id: string; lead_id: string | null; job_type: string | null; status: string }[];
};

export type NewQuote = {
	contact_id: string;
	lead_id: string | null;
	job_id: string | null;
	title: string;
	notes: string;
	terms: string;
	/** YYYY-MM-DD, or "" for none. */
	valid_until: string;
	lines: BuilderLine[];
};

export type QuoteRevision = Omit<NewQuote, "contact_id" | "lead_id" | "job_id"> & {
	/** The version the owner was looking at: a newer one on the computer is a `409 changed`. */
	version: number;
	/** Changing an approved or sent estimate puts it back to draft as a new version. */
	reopen: boolean;
};

export type QuoteMade = { estimate_id: string; number: number; version: number; total: Money; tax_status: Priced["tax_status"] };

export type QuoteForEdit = {
	estimate_id: string;
	number: number;
	version: number;
	state: string;
	contact_id: string;
	currency: string;
	title: string;
	notes: string;
	terms: string;
	valid_until: string | null;
	lines: DraftLine[];
};

export type QuotePreview = {
	business: string | null;
	number: number;
	version: number;
	title: string;
	notes: string | null;
	terms: string | null;
	/** A marked-up line shows no unit price: the customer sees the line's amount only. */
	lines: { description: string; unit: string; quantity: string; unit_price: Money | null; amount: Money }[];
	subtotal: Money;
	tax_status: Priced["tax_status"];
	tax: Money | null;
	total: Money;
	valid_until: string | null;
	version_hash: string;
	link: string | null;
	link_state: "links_off" | "ready" | "not_sent";
};

export type QuoteTemplate = { id: string; name: string; title: string; lines: number; updated_at: string };
export type QuoteTemplateDetail = { id: string; name: string; title: string; terms: string; lines: DraftLine[] };

export type QuoteDraft = { title: string; lines: DraftLine[]; questions: string[]; source: string; note: string };

export type QuoteAnswer = {
	id: string;
	estimate_id: string;
	estimate_number: number;
	estimate_title: string;
	version: number;
	kind: "accepted" | "question";
	signer_name: string | null;
	question: string | null;
	answered_at: string;
	/** applied: the estimate is now accepted. stale: it changed or closed first, so nothing was applied. */
	outcome: "applied" | "stale" | "question" | null;
	detail: string | null;
	seen: boolean;
};

export type QuotesApi = {
	quotePriceBook(q: string): Promise<{ currency: string; items: PriceBookItem[] }>;
	quoteSubjects(contactId: string): Promise<QuoteSubjects>;
	priceQuote(lines: BuilderLine[]): Promise<Priced>;
	createQuote(q: NewQuote): Promise<QuoteMade>;
	reviseQuote(id: string, r: QuoteRevision): Promise<QuoteMade>;
	quoteForEdit(id: string): Promise<QuoteForEdit>;
	quotePreview(id: string): Promise<QuotePreview>;
	quoteTemplates(): Promise<{ templates: QuoteTemplate[] }>;
	quoteTemplate(id: string): Promise<QuoteTemplateDetail>;
	saveQuoteTemplate(estimateId: string, name: string): Promise<{ template_id: string }>;
	archiveQuoteTemplate(id: string): Promise<{ template_id: string }>;
	/** 503 drafter_off, 409 no_price_book, 422 bad_words, 502/504 draft_failed: each with a plain message. */
	draftQuote(words: string): Promise<QuoteDraft>;
	quoteAnswers(which: { unseen: true } | { estimate_id: string }): Promise<{ answers: QuoteAnswer[] }>;
	markQuoteAnswersSeen(ids: string[]): Promise<{ seen: number }>;
};

/** "12.5" (percent, as typed) as basis points; null for anything that is not a plain percent. */
export function percentToBps(text: string): number | null {
	const t = text.trim().replace(/%$/, "").trim();
	if (t === "") return 0;
	const m = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(t);
	if (!m) return null;
	const bps = Number(m[1]) * 100 + Number(((m[2] ?? "") + "00").slice(0, 2));
	return Number.isSafeInteger(bps) ? bps : null;
}

/** Basis points as a percent to show or prefill: 1250 → "12.5". */
export function bpsText(bps: number): string {
	const whole = Math.floor(bps / 100);
	const part = bps % 100;
	return part === 0 ? String(whole) : `${whole}.${String(part).padStart(2, "0").replace(/0$/, "")}`;
}

/** A proposed line as a line to send: the server checks it again either way. */
export const toBuilderLine = (l: DraftLine | BuilderLine): BuilderLine => ({
	item_code: l.item_code,
	description: l.description,
	quantity: l.quantity,
	unit: l.unit,
	unit_price_minor: l.unit_price_minor,
	markup_bps: l.markup_bps,
	tax_class: l.tax_class,
});

/** The first line the computer would refuse for want of a price, in the owner's words; null if none. */
export function needsPrice(lines: BuilderLine[]): string | null {
	const i = lines.findIndex((l) => l.item_code === null && l.unit_price_minor === null);
	if (i < 0) return null;
	return `Line ${i + 1} needs a price: ${lines[i]?.description || "no description"}. Type a price or take the line out.`;
}

export const ANSWER_WORDS: Record<NonNullable<QuoteAnswer["outcome"]>, string> = {
	applied: "Accepted. The estimate is marked accepted.",
	stale: "Not applied: the estimate changed or closed before this was read.",
	question: "A question for you",
};
