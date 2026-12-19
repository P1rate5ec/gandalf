// The pretend computer's estimate builder (EXPO_PUBLIC_GANDALF_MOCK=1). Fictional prices. It prices
// the way the computer does (src/domain/pricing/estimate.ts): quantity x unit price x (1 + markup),
// rounded once, half up, in integer minor units; 13 percent tax added on standard lines. The app
// itself never adds anything up: only this pretend computer does, standing in for the real one.

import { ApiError } from "./client";
import type {
	BuilderLine,
	DraftLine,
	NewQuote,
	PriceBookItem,
	Priced,
	QuoteAnswer,
	QuoteDraft,
	QuoteForEdit,
	QuoteMade,
	QuotePreview,
	QuoteRevision,
	QuoteSubjects,
	QuoteTemplate,
	QuoteTemplateDetail,
} from "./quotes";
import type { Estimate, Money } from "./types";

const CURRENCY = "CAD";
const TAX_BPS = 1300n;
const MAX_MARKUP_BPS = 100_000;
const QTY_SCALE = 1000n;

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}
const CAD = (minor: number): Money => ({ minor, currency: CURRENCY });

export const MOCK_PRICE_BOOK: PriceBookItem[] = [
	{ code: "DECK-CEDAR", description: "Cedar decking, supplied and installed", unit: "sqft", price: CAD(1250), tax_class: "standard" },
	{ code: "RAIL-AL", description: "Aluminum railing", unit: "ft", price: CAD(6500), tax_class: "standard" },
	{ code: "STAIR-3", description: "Three-step stair", unit: "each", price: CAD(42_000), tax_class: "standard" },
	{ code: "TILE-FLOOR", description: "Floor tile, laid", unit: "sqft", price: CAD(1400), tax_class: "standard" },
	{ code: "LAB-HR", description: "Labour", unit: "hour", price: CAD(8500), tax_class: "standard" },
	{ code: "PERMIT", description: "Building permit (at cost)", unit: "each", price: CAD(25_000), tax_class: "exempt" },
];

/** "12.5" as thousandths; null when it is not a plain positive quantity. */
function qtyOf(text: string): bigint | null {
	const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim());
	if (!m) return null;
	const q = BigInt(m[1] ?? "0") * QTY_SCALE + BigInt(`${m[2] ?? ""}000`.slice(0, 3));
	return q > 0n ? q : null;
}

function amountOf(unit: number, qty: bigint, bps: number): number {
	const num = BigInt(unit) * qty * (10_000n + BigInt(bps));
	const den = QTY_SCALE * 10_000n;
	return Number((num * 2n + den) / (2n * den));
}

type Row = {
	description: string;
	unit: string;
	quantity: string;
	unit_minor: number;
	markup_bps: number;
	amount: number;
	tax_class: "standard" | "exempt";
	item_code: string | null;
	own_price: number | null;
};

type Stored = { estimate: Estimate; terms: string; rows: Row[]; versionMadeAt: Date };

let counter = 0;
const nextId = () => `00000000-0000-4000-8000-${String(900 + ++counter).padStart(12, "0")}`;

export class MockQuotes {
	private readonly stored = new Map<string, Stored>();
	private readonly templates: (QuoteTemplateDetail & { updated_at: string; archived: boolean })[] = [];
	private readonly answers: QuoteAnswer[] = [];

	constructor(
		private readonly now: () => Date,
		private readonly estimates: Estimate[],
		private readonly contactName: (id: string) => string | null | undefined,
		private readonly changed: () => void,
	) {
		this.templates.push({
			id: nextId(),
			name: "Standard cedar deck",
			title: "Cedar deck",
			terms: "Half before we start, the rest on completion.",
			lines: [
				this.bookDraft({ item_code: "DECK-CEDAR", quantity: "192", markup_bps: 0 }),
				this.bookDraft({ item_code: "RAIL-AL", quantity: "28", markup_bps: 0 }),
				this.bookDraft({ item_code: "STAIR-3", quantity: "1", markup_bps: 0 }),
			],
			updated_at: new Date(now().getTime() - 9 * 86_400_000).toISOString(),
			archived: false,
		});
		const sent = estimates.find((e) => e.state === "sent");
		if (sent)
			this.answers.push({
				id: nextId(),
				estimate_id: sent.id,
				estimate_number: sent.number,
				estimate_title: sent.title,
				version: sent.version,
				kind: "question",
				signer_name: null,
				question: "Could the railing be black instead of white?",
				answered_at: new Date(now().getTime() - 3 * 3_600_000).toISOString(),
				outcome: "question",
				detail: null,
				seen: false,
			});
	}

	private bookDraft(l: { item_code: string; quantity: string; markup_bps: number }): DraftLine {
		const item = MOCK_PRICE_BOOK.find((i) => i.code === l.item_code);
		return {
			item_code: l.item_code,
			description: "",
			quantity: l.quantity,
			unit: item?.unit ?? "",
			unit_price_minor: null,
			markup_bps: l.markup_bps,
			tax_class: item?.tax_class ?? "standard",
			book_price: item?.price ?? null,
			status: item ? "priced" : "needs_price",
			note: item ? null : "This item is no longer in the price book.",
		};
	}

	priceBook(q: string) {
		const words = q.trim().toLowerCase();
		const items = MOCK_PRICE_BOOK.filter((i) => words === "" || `${i.code} ${i.description}`.toLowerCase().includes(words));
		return { currency: CURRENCY, items };
	}

	subjects(contactId: string): QuoteSubjects {
		if (this.contactName(contactId) === undefined) refuse(404, "not_found", "There is no such contact.");
		return { leads: [{ id: `lead_${contactId}`, job_type: "Renovation", status: "qualified" }], jobs: [] };
	}

	private rows(lines: BuilderLine[]): Row[] {
		if (lines.length < 1 || lines.length > 60) refuse(400, "bad_request", "Send 1 to 60 lines.");
		return lines.map((l, i) => {
			const n = i + 1;
			const qty = qtyOf(l.quantity);
			if (qty === null) refuse(422, "invalid_input", `Line ${n}: the quantity is not a plain number.`);
			if (!Number.isSafeInteger(l.markup_bps) || l.markup_bps < 0 || l.markup_bps > MAX_MARKUP_BPS)
				refuse(422, "invalid_input", "A markup is between 0 and 1000 percent.");
			if (l.item_code !== null) {
				const item = MOCK_PRICE_BOOK.find((x) => x.code.toLowerCase() === l.item_code?.toLowerCase());
				if (!item) refuse(404, "not_found", `Line ${n}: ${l.item_code} is not in the price book.`);
				if (l.unit_price_minor !== null) refuse(422, "invalid_input", `Line ${n}: a price book line takes its price from the price book.`);
				return {
					description: l.description.trim() || item.description,
					unit: l.unit.trim() || item.unit,
					quantity: l.quantity,
					unit_minor: item.price.minor,
					markup_bps: l.markup_bps,
					amount: amountOf(item.price.minor, qty, l.markup_bps),
					tax_class: item.tax_class,
					item_code: item.code,
					own_price: null,
				};
			}
			if (l.unit_price_minor === null) refuse(422, "invalid_input", `Line ${n} needs a price: ${l.description}`);
			if (l.description.trim().length === 0) refuse(422, "invalid_input", `Line ${n} needs a description.`);
			return {
				description: l.description.trim(),
				unit: l.unit.trim(),
				quantity: l.quantity,
				unit_minor: l.unit_price_minor,
				markup_bps: l.markup_bps,
				amount: amountOf(l.unit_price_minor, qty, l.markup_bps),
				tax_class: l.tax_class,
				item_code: null,
				own_price: l.unit_price_minor,
			};
		});
	}

	private totals(rows: Row[]) {
		const subtotal = rows.reduce((s, r) => s + r.amount, 0);
		const taxable = rows.filter((r) => r.tax_class === "standard").reduce((s, r) => s + r.amount, 0);
		const tax = Number((BigInt(taxable) * TAX_BPS * 2n + 10_000n) / 20_000n);
		return { subtotal, tax, total: subtotal + tax };
	}

	price(lines: BuilderLine[]): Priced {
		const rows = this.rows(lines);
		const t = this.totals(rows);
		return {
			lines: rows.map((r) => ({
				description: r.description,
				unit: r.unit,
				quantity: r.quantity,
				unit_price: CAD(r.unit_minor),
				markup_bps: r.markup_bps,
				amount: CAD(r.amount),
			})),
			subtotal: CAD(t.subtotal),
			tax_status: "added",
			tax: CAD(t.tax),
			total: CAD(t.total),
		};
	}

	private store(
		id: string,
		number: number,
		version: number,
		contactId: string,
		q: Omit<NewQuote, "contact_id" | "lead_id" | "job_id">,
		jobId: string | null,
	): QuoteMade {
		if (q.title.trim().length === 0) refuse(422, "invalid_input", "Give the estimate a title.");
		const rows = this.rows(q.lines);
		const t = this.totals(rows);
		const estimate: Estimate = {
			id,
			number,
			version,
			state: "draft",
			title: q.title.trim(),
			notes: q.notes.trim() || null,
			terms: q.terms.trim() || null,
			contact_id: contactId,
			contact: this.contactName(contactId) ?? null,
			job_id: jobId,
			subtotal: CAD(t.subtotal),
			tax_status: "added",
			tax: CAD(t.tax),
			total: CAD(t.total),
			valid_until: q.valid_until ? new Date(`${q.valid_until}T23:59:59Z`).toISOString() : null,
			lines: rows.map((r) => ({ description: r.description, unit: r.unit, quantity: r.quantity, unit_price: CAD(r.unit_minor), amount: CAD(r.amount) })),
		};
		const at = this.estimates.findIndex((e) => e.id === id);
		if (at >= 0) this.estimates[at] = estimate;
		else this.estimates.unshift(estimate);
		this.stored.set(id, { estimate, terms: q.terms.trim(), rows, versionMadeAt: this.now() });
		this.changed();
		return { estimate_id: id, number, version, total: estimate.total, tax_status: "added" };
	}

	create(q: NewQuote): QuoteMade {
		if (this.contactName(q.contact_id) === undefined) refuse(404, "not_found", "There is no such contact.");
		if (q.lead_id !== null && q.job_id !== null) refuse(400, "bad_request", "An estimate is for a lead or a job, not both.");
		const number = Math.max(2000, ...this.estimates.map((e) => e.number)) + 1;
		return this.store(nextId(), number, 1, q.contact_id, q, q.job_id);
	}

	revise(id: string, r: QuoteRevision): QuoteMade {
		const e = this.estimates.find((x) => x.id === id);
		if (!e) refuse(404, "not_found", "There is no such estimate.");
		if (e.version !== r.version) refuse(409, "changed", "This estimate changed since you saw it. Open it again.");
		if (e.state !== "draft" && !r.reopen) refuse(409, "not_allowed", "This estimate is out of draft. Change it as a new version.");
		if (["accepted", "declined", "expired"].includes(e.state)) refuse(409, "not_allowed", `An estimate that is ${e.state} cannot be changed.`);
		const terms = r.terms.trim() === "" ? (this.stored.get(id)?.terms ?? e.terms ?? "") : r.terms;
		return this.store(id, e.number, e.version + 1, e.contact_id, { ...r, terms }, e.job_id);
	}

	forEdit(id: string): QuoteForEdit {
		const e = this.estimates.find((x) => x.id === id);
		if (!e) refuse(404, "not_found", "There is no such estimate.");
		const s = this.stored.get(id);
		const lines: DraftLine[] = s
			? s.rows.map((r) =>
					r.item_code !== null
						? { ...this.bookDraft({ item_code: r.item_code, quantity: r.quantity, markup_bps: r.markup_bps }), description: r.description }
						: {
								item_code: null,
								description: r.description,
								quantity: r.quantity,
								unit: r.unit,
								unit_price_minor: r.own_price,
								markup_bps: r.markup_bps,
								tax_class: r.tax_class,
								book_price: null,
								status: "priced",
								note: null,
							},
				)
			: e.lines.map((l) => ({
					item_code: null,
					description: l.description,
					quantity: l.quantity,
					unit: l.unit,
					unit_price_minor: l.unit_price.minor,
					markup_bps: 0,
					tax_class: "standard",
					book_price: null,
					status: "priced",
					note: null,
				}));
		return {
			estimate_id: e.id,
			number: e.number,
			version: e.version,
			state: e.state,
			contact_id: e.contact_id,
			currency: e.total.currency,
			title: e.title,
			notes: e.notes ?? "",
			terms: e.terms ?? "",
			valid_until: e.valid_until,
			lines,
		};
	}

	preview(id: string): QuotePreview {
		const e = this.estimates.find((x) => x.id === id);
		if (!e) refuse(404, "not_found", "There is no such estimate.");
		const rows = this.stored.get(id)?.rows;
		return {
			business: "Cedar & Stone Renovations",
			number: e.number,
			version: e.version,
			title: e.title,
			notes: e.notes,
			terms: e.terms ?? null,
			lines: e.lines.map((l, i) => ({ ...l, unit_price: (rows?.[i]?.markup_bps ?? 0) > 0 ? null : l.unit_price })),
			subtotal: e.subtotal,
			tax_status: e.tax_status,
			tax: e.tax,
			total: e.total,
			valid_until: e.valid_until,
			version_hash: "0".repeat(64),
			link: e.state === "sent" ? `https://example.test/e/e1${"a".repeat(64)}` : null,
			link_state: e.state === "sent" ? "ready" : "not_sent",
		};
	}

	listTemplates(): { templates: QuoteTemplate[] } {
		return {
			templates: this.templates
				.filter((t) => !t.archived)
				.map((t) => ({ id: t.id, name: t.name, title: t.title, lines: t.lines.length, updated_at: t.updated_at })),
		};
	}

	template(id: string): QuoteTemplateDetail {
		const t = this.templates.find((x) => x.id === id && !x.archived);
		if (!t) refuse(404, "not_found", "There is no such template.");
		return { id: t.id, name: t.name, title: t.title, terms: t.terms, lines: t.lines };
	}

	saveTemplate(estimateId: string, name: string) {
		const clean = name.trim();
		if (clean.length < 1 || clean.length > 80) refuse(400, "bad_request", "Send the estimate and a name.");
		if (this.templates.some((t) => !t.archived && t.name.toLowerCase() === clean.toLowerCase()))
			refuse(409, "not_allowed", "A template with that name already exists.");
		const e = this.forEdit(estimateId);
		const id = nextId();
		this.templates.unshift({ id, name: clean, title: e.title, terms: e.terms, lines: e.lines, updated_at: this.now().toISOString(), archived: false });
		return { template_id: id };
	}

	archiveTemplate(id: string) {
		const t = this.templates.find((x) => x.id === id && !x.archived);
		if (!t) refuse(404, "not_found", "There is no such template.");
		t.archived = true;
		return { template_id: id };
	}

	/** The pretend drafting help: matches price book words in what was said; the rest needs a price. */
	draft(words: string): QuoteDraft {
		const said = words.trim();
		if (said.length < 3 || said.length > 2000) refuse(422, "bad_words", "Describe the job in 3 to 2000 characters.");
		const lower = said.toLowerCase();
		const lines: DraftLine[] = [];
		const number = (near: string) => {
			const m = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:sq\\s*ft|square feet|feet|ft|hours?|)\\s*(?:of\\s+)?[a-z ]{0,20}${near}`).exec(lower);
			return m?.[1] ?? "1";
		};
		if (/deck/.test(lower)) lines.push(this.bookDraft({ item_code: "DECK-CEDAR", quantity: number("deck"), markup_bps: 0 }));
		if (/rail/.test(lower)) lines.push(this.bookDraft({ item_code: "RAIL-AL", quantity: number("rail"), markup_bps: 0 }));
		if (/stair|step/.test(lower)) lines.push(this.bookDraft({ item_code: "STAIR-3", quantity: "1", markup_bps: 0 }));
		if (/tile/.test(lower)) lines.push(this.bookDraft({ item_code: "TILE-FLOOR", quantity: number("tile"), markup_bps: 0 }));
		if (/permit/.test(lower)) lines.push(this.bookDraft({ item_code: "PERMIT", quantity: "1", markup_bps: 0 }));
		for (const extra of [/haul|dump|disposal/, /hot tub|pergola|lighting/]) {
			const m = extra.exec(lower);
			if (m)
				lines.push({
					item_code: null,
					description: m[0][0]?.toUpperCase() + m[0].slice(1),
					quantity: "1",
					unit: "job",
					unit_price_minor: null,
					markup_bps: 0,
					tax_class: "standard",
					book_price: null,
					status: "needs_price",
					note: "Not in the price book. Type a price.",
				});
		}
		return {
			title: /deck/.test(lower) ? "Deck" : /tile/.test(lower) ? "Tile work" : "Estimate",
			lines,
			questions: lines.length === 0 ? ["Nothing said matched the price book. Which items should it have?"] : [],
			source: "practice",
			note: "A proposal from the price book. Check every line; nothing is saved until you create the estimate.",
		};
	}

	listAnswers(which: { unseen: true } | { estimate_id: string }) {
		return { answers: this.answers.filter((a) => ("unseen" in which ? !a.seen : a.estimate_id === which.estimate_id)) };
	}

	markSeen(ids: string[]) {
		let seen = 0;
		for (const a of this.answers)
			if (ids.includes(a.id) && !a.seen) {
				a.seen = true;
				seen++;
			}
		this.changed();
		return { seen };
	}
}
