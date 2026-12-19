import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import type { BuilderLine, DraftLine, PriceBookItem, Priced, QuoteDraft, QuoteForEdit, QuoteSubjects, QuoteTemplate } from "../api/quotes";
import { bpsText, needsPrice, percentToBps } from "../api/quotes";
import type { ContactSummary, Money } from "../api/types";
import { amountText, displayName, formatMoney, parseAmount, redactCards } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, EmptyView, Field, LoadingView, Notice, Pill, Row, Screen, ScreenHeader, SectionTitle, Sheet, Txt } from "../ui/components";
import { space } from "../ui/theme";
import { HoldToTalk } from "./parts/HoldToTalk";

/*
 * The estimate builder (contract "quotes", D-166). Lines come from the price book (code, quantity,
 * markup) or are the owner's own (description, quantity, price). The phone adds nothing up: the
 * totals shown are the computer's, asked again after every change. Nothing is saved until "Create";
 * sending stays on the estimate's page, through Approve and Face ID.
 */

/** A line being edited: what is typed, kept as text until it is sent. */
export type EditLine = {
	key: string;
	item_code: string | null;
	description: string;
	unit: string;
	quantity: string;
	/** The owner's own price, as typed (own lines only). */
	priceText: string;
	markupText: string;
	tax_class: "standard" | "exempt";
	/** Today's price book price (price book lines), shown, never sent. */
	book_price: Money | null;
	note: string | null;
};

let keys = 0;
const key = () => `l${++keys}`;

export function editLineOf(l: DraftLine, currency: string): EditLine {
	return {
		key: key(),
		item_code: l.item_code,
		description: l.description,
		unit: l.unit,
		quantity: l.quantity,
		priceText: l.unit_price_minor === null || l.item_code !== null ? "" : amountText({ minor: l.unit_price_minor, currency }),
		markupText: l.markup_bps === 0 ? "" : bpsText(l.markup_bps),
		tax_class: l.tax_class,
		book_price: l.book_price,
		note: l.note,
	};
}

/** The lines as the computer takes them, or the first problem in the owner's words. */
export function builderLinesOf(lines: EditLine[], currency: string): { ok: true; lines: BuilderLine[] } | { ok: false; message: string } {
	if (lines.length === 0) return { ok: false, message: "Add a line from the price book, or one of your own." };
	const out: BuilderLine[] = [];
	for (const [i, l] of lines.entries()) {
		const n = i + 1;
		const markup = percentToBps(l.markupText);
		if (markup === null) return { ok: false, message: `Line ${n}: type the markup as a percent, like 15 or 12.5.` };
		if (!/^\d+(\.\d{1,3})?$/.test(l.quantity.trim())) return { ok: false, message: `Line ${n}: type the quantity as a number, like 10 or 2.5.` };
		let price: number | null = null;
		if (l.item_code === null) {
			if (l.description.trim().length === 0) return { ok: false, message: `Line ${n} needs a description.` };
			if (l.priceText.trim() !== "") {
				const m = parseAmount(l.priceText, currency);
				if (m === null) return { ok: false, message: `Line ${n}: type the price as an amount, like 85 or 85.50.` };
				price = m.minor;
			}
		}
		out.push({
			item_code: l.item_code,
			description: l.description.trim(),
			quantity: l.quantity.trim(),
			unit: l.unit.trim(),
			unit_price_minor: price,
			markup_bps: markup,
			tax_class: l.tax_class,
		});
	}
	const missing = needsPrice(out);
	return missing === null ? { ok: true, lines: out } : { ok: false, message: missing };
}

type Subject = { kind: "lead" | "job"; id: string } | null;

export default function QuoteBuilderScreen({ priceDelayMs = 400 }: { priceDelayMs?: number }) {
	const params = useLocalSearchParams<{ estimate?: string; contact?: string; name?: string }>();
	const editing = params.estimate ? String(params.estimate) : null;
	const router = useRouter();
	const { api } = useSession();

	const [loading, setLoading] = useState(editing !== null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [seen, setSeen] = useState<QuoteForEdit | null>(null);
	const [contact, setContact] = useState<{ id: string; name: string } | null>(
		params.contact ? { id: String(params.contact), name: params.name ? String(params.name) : "This customer" } : null,
	);
	const [subjects, setSubjects] = useState<QuoteSubjects | null>(null);
	const [subject, setSubject] = useState<Subject>(null);
	const [title, setTitle] = useState("");
	const [notes, setNotes] = useState("");
	const [terms, setTerms] = useState("");
	const [validUntil, setValidUntil] = useState("");
	const [lines, setLines] = useState<EditLine[]>([]);
	const [currency, setCurrency] = useState("CAD");
	const [priced, setPriced] = useState<Priced | null>(null);
	const [priceProblem, setPriceProblem] = useState<string | null>(null);
	const [pricing, setPricing] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" | "plain" } | null>(null);
	const [saving, setSaving] = useState(false);
	const [sheet, setSheet] = useState<null | "contact" | "book" | "templates" | "draft">(null);

	// Editing: the estimate as builder lines, at today's price book prices.
	useEffect(() => {
		if (editing === null) return;
		let alive = true;
		api
			.quoteForEdit(editing)
			.then((e) => {
				if (!alive) return;
				setSeen(e);
				setContact({ id: e.contact_id, name: "" });
				setTitle(e.title);
				setNotes(e.notes);
				setTerms(e.terms);
				setValidUntil(e.valid_until ? e.valid_until.slice(0, 10) : "");
				setCurrency(e.currency);
				setLines(e.lines.map((l) => editLineOf(l, e.currency)));
			})
			.catch((err) => alive && setLoadError(refusalWords(err)))
			.finally(() => alive && setLoading(false));
		return () => {
			alive = false;
		};
	}, [api, editing]);

	// The business's currency, from the price book answer.
	useEffect(() => {
		let alive = true;
		api
			.quotePriceBook("")
			.then((b) => alive && setCurrency(b.currency))
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [api]);

	// What the estimate can be for: the contact's open leads and jobs.
	useEffect(() => {
		if (contact === null || editing !== null) return;
		let alive = true;
		setSubjects(null);
		api
			.quoteSubjects(contact.id)
			.then((s) => {
				if (!alive) return;
				setSubjects(s);
				const first = s.leads[0] ? { kind: "lead" as const, id: s.leads[0].id } : s.jobs[0] ? { kind: "job" as const, id: s.jobs[0].id } : null;
				setSubject(first);
			})
			.catch((err) => alive && setNotice({ text: refusalWords(err), tone: "danger" }));
		return () => {
			alive = false;
		};
	}, [api, contact, editing]);

	// The computer's totals, asked again after each change (a short pause first).
	const asked = useRef(0);
	useEffect(() => {
		const built = builderLinesOf(lines, currency);
		if (!built.ok) {
			setPriced(null);
			setPriceProblem(lines.length === 0 ? null : built.message);
			return;
		}
		const n = ++asked.current;
		setPricing(true);
		const timer = setTimeout(() => {
			api
				.priceQuote(built.lines)
				.then((p) => {
					if (n !== asked.current) return;
					setPriced(p);
					setPriceProblem(null);
				})
				.catch((err) => {
					if (n !== asked.current) return;
					setPriced(null);
					setPriceProblem(refusalWords(err));
				})
				.finally(() => n === asked.current && setPricing(false));
		}, priceDelayMs);
		return () => clearTimeout(timer);
	}, [api, lines, currency, priceDelayMs]);

	const change = (k: string, patch: Partial<EditLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
	const remove = (k: string) => setLines((ls) => ls.filter((l) => l.key !== k));
	const addOwn = () =>
		setLines((ls) => [
			...ls,
			{
				key: key(),
				item_code: null,
				description: "",
				unit: "",
				quantity: "1",
				priceText: "",
				markupText: "",
				tax_class: "standard",
				book_price: null,
				note: null,
			},
		]);
	const addBook = (i: PriceBookItem) => {
		setLines((ls) => [
			...ls,
			{
				key: key(),
				item_code: i.code,
				description: "",
				unit: i.unit,
				quantity: "1",
				priceText: "",
				markupText: "",
				tax_class: i.tax_class,
				book_price: i.price,
				note: null,
			},
		]);
		setCurrency(i.price.currency);
		setSheet(null);
	};
	const takeProposal = (d: { title: string; terms?: string; lines: DraftLine[] }, from: string) => {
		setLines((ls) => [...ls, ...d.lines.map((l) => editLineOf(l, currency))]);
		if (title.trim() === "") setTitle(d.title);
		if (d.terms && terms.trim() === "") setTerms(d.terms);
		setSheet(null);
		const unpriced = d.lines.filter((l) => l.status === "needs_price").length;
		setNotice({
			text: `${from}: ${d.lines.length} ${d.lines.length === 1 ? "line" : "lines"} added.${unpriced ? ` ${unpriced} need${unpriced === 1 ? "s" : ""} a price from you.` : ""} Check them before you create the estimate.`,
			tone: "plain",
		});
	};

	const save = async () => {
		setNotice(null);
		const built = builderLinesOf(lines, currency);
		if (!built.ok) return setNotice({ text: built.message, tone: "danger" });
		if (title.trim().length === 0) return setNotice({ text: "Give the estimate a title.", tone: "danger" });
		if (validUntil.trim() !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil.trim()))
			return setNotice({ text: "Type the last day like 2027-03-31, or leave it empty.", tone: "danger" });
		setSaving(true);
		try {
			if (seen) {
				const made = await api.reviseQuote(seen.estimate_id, {
					version: seen.version,
					title: title.trim(),
					notes,
					terms,
					valid_until: validUntil.trim(),
					lines: built.lines,
					reopen: seen.state !== "draft",
				});
				router.replace(`/estimates/${encodeURIComponent(made.estimate_id)}` as never);
			} else {
				if (contact === null) {
					setNotice({ text: "Choose the customer first.", tone: "danger" });
					return;
				}
				const made = await api.createQuote({
					contact_id: contact.id,
					lead_id: subject?.kind === "lead" ? subject.id : null,
					job_id: subject?.kind === "job" ? subject.id : null,
					title: title.trim(),
					notes,
					terms,
					valid_until: validUntil.trim(),
					lines: built.lines,
				});
				router.replace(`/estimates/${encodeURIComponent(made.estimate_id)}` as never);
			}
		} catch (err) {
			setNotice({ text: refusalWords(err), tone: "danger" });
		} finally {
			setSaving(false);
		}
	};

	if (loading)
		return (
			<Screen>
				<ScreenHeader title="Change estimate" back />
				<LoadingView />
			</Screen>
		);
	if (loadError)
		return (
			<Screen>
				<ScreenHeader title="Change estimate" back />
				<Notice text={loadError} tone="danger" testID="quote-load-error" />
			</Screen>
		);

	const subjectOptions = subjects
		? [
				...subjects.leads.map((l) => ({ value: `lead:${l.id}`, label: `Lead: ${l.job_type ?? "no job type"}` })),
				...subjects.jobs.map((j) => ({ value: `job:${j.id}`, label: `Job: ${j.job_type ?? "no job type"}` })),
			]
		: [];

	return (
		<Screen>
			<ScreenHeader title={seen ? `Change estimate ${seen.number}` : "New estimate"} back subtitle={seen ? `Now version ${seen.version}` : undefined} />
			<ScrollView contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
				{notice ? <Notice text={notice.text} tone={notice.tone} testID="quote-notice" /> : null}
				{seen && seen.state !== "draft" ? (
					<Notice
						text={`This estimate is ${seen.state.replace(/_/g, " ")}. Saving makes version ${seen.version + 1}, back in draft: approve it and send it again. A link the customer has stops working for the old version.`}
						tone="plain"
					/>
				) : null}

				{seen ? null : (
					<Card>
						<Txt variant="small" muted>
							Customer
						</Txt>
						<Row
							title={contact ? contact.name : "Choose the customer"}
							icon="person-outline"
							onPress={() => setSheet("contact")}
							testID="quote-contact"
							accessibilityHint="Opens the list of contacts"
						/>
						{contact && subjects && subjectOptions.length > 0 ? (
							<Chips
								label="For"
								value={subject ? `${subject.kind}:${subject.id}` : ""}
								onChange={(v) => setSubject({ kind: v.startsWith("job:") ? "job" : "lead", id: v.slice(v.indexOf(":") + 1) })}
								options={subjectOptions}
								testID="quote-subject"
							/>
						) : null}
						{contact && subjects && subjectOptions.length === 0 ? <Txt muted>No open lead or job: the estimate is for the customer only.</Txt> : null}
					</Card>
				)}

				<Field label="Title" value={title} onChangeText={setTitle} maxLength={200} placeholder="Back deck, cedar" testID="quote-title" />

				<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
					<Button label="Draft it for me" icon="sparkles-outline" kind="secondary" onPress={() => setSheet("draft")} testID="quote-draft-open" />
					<Button label="From a template" icon="copy-outline" kind="secondary" onPress={() => setSheet("templates")} testID="quote-templates-open" />
				</View>

				<SectionTitle>Lines</SectionTitle>
				{lines.length === 0 ? <EmptyView icon="list-outline" title="No lines yet" detail="Add from the price book, or a line of your own." /> : null}
				{lines.map((l, i) => (
					<LineEditor
						key={l.key}
						line={l}
						n={i + 1}
						amount={priced?.lines[i]?.amount ?? null}
						onChange={(p) => change(l.key, p)}
						onRemove={() => remove(l.key)}
					/>
				))}
				<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
					<Button label="From the price book" icon="pricetags-outline" onPress={() => setSheet("book")} testID="quote-add-book" />
					<Button label="My own line" icon="add" kind="secondary" onPress={addOwn} testID="quote-add-own" />
				</View>

				<Card>
					<Txt variant="small" muted>
						Totals from the computer's pricing
					</Txt>
					{priced ? (
						<View testID="quote-totals" accessible accessibilityLabel={`Subtotal ${formatMoney(priced.subtotal)}. Total ${formatMoney(priced.total)}.`}>
							<Txt>{`Subtotal ${formatMoney(priced.subtotal)}`}</Txt>
							<Txt>{`Tax ${priced.tax_status === "unknown" ? "not set yet" : priced.tax_status === "included" ? "included" : formatMoney(priced.tax, undefined, "not set yet")}`}</Txt>
							<Txt variant="title" testID="quote-total">{`Total ${formatMoney(priced.total)}`}</Txt>
						</View>
					) : (
						<Txt muted testID="quote-price-problem">
							{pricing ? "Pricing…" : (priceProblem ?? "Add a line to see the total.")}
						</Txt>
					)}
				</Card>

				<Field label="Notes for the customer" value={notes} onChangeText={setNotes} maxLength={2000} multiline testID="quote-notes" />
				<Field
					label="Terms"
					value={terms}
					onChangeText={setTerms}
					maxLength={4000}
					multiline
					placeholder="Half before we start, the rest on completion."
					testID="quote-terms"
				/>
				<Field
					label="Good until (YYYY-MM-DD, optional)"
					value={validUntil}
					onChangeText={setValidUntil}
					maxLength={10}
					autoCapitalize="none"
					keyboardType="numbers-and-punctuation"
					testID="quote-valid-until"
				/>

				<Button
					label={seen ? "Save the new version" : "Create estimate"}
					icon="checkmark"
					kind="good"
					onPress={() => void save()}
					busy={saving}
					testID="quote-save"
				/>
				<Txt variant="small" muted>
					Nothing goes to the customer from here. On the estimate's page you approve it, then send it; text and email wait in Approve for Face ID.
				</Txt>
			</ScrollView>

			<ContactSheet
				visible={sheet === "contact"}
				onClose={() => setSheet(null)}
				onPick={(c) => {
					setContact({ id: c.id, name: displayName(c.name, c.phone) });
					setSheet(null);
				}}
			/>
			<PriceBookSheet visible={sheet === "book"} onClose={() => setSheet(null)} onPick={addBook} />
			<TemplatesSheet visible={sheet === "templates"} onClose={() => setSheet(null)} onPick={(t) => takeProposal(t, `Template ${t.name}`)} />
			<DraftSheet visible={sheet === "draft"} onClose={() => setSheet(null)} onTake={(d) => takeProposal(d, "Drafted from your words")} />
		</Screen>
	);
}

function LineEditor({
	line: l,
	n,
	amount,
	onChange,
	onRemove,
}: {
	line: EditLine;
	n: number;
	amount: Money | null;
	onChange: (p: Partial<EditLine>) => void;
	onRemove: () => void;
}) {
	const book = l.item_code !== null;
	const unpriced = !book && l.priceText.trim() === "";
	return (
		<Card tone={unpriced ? "danger" : undefined}>
			<View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.s }}>
				<Txt variant="heading" style={{ flex: 1 }}>
					{book ? `${n}. ${l.item_code}` : `${n}. Your own line`}
				</Txt>
				{unpriced ? <Pill label="Needs a price" tone="danger" /> : amount ? <Txt testID={`quote-line-amount-${n}`}>{formatMoney(amount)}</Txt> : null}
			</View>
			{book ? <Txt muted>{`${redactCards(l.description) || "From the price book"} · ${formatMoney(l.book_price)} per ${l.unit || "unit"}`}</Txt> : null}
			{l.note ? (
				<Txt variant="small" muted>
					{l.note}
				</Txt>
			) : null}
			{book ? null : (
				<Field
					label={`Line ${n} description`}
					value={l.description}
					onChangeText={(v) => onChange({ description: v })}
					maxLength={500}
					testID={`quote-line-desc-${n}`}
				/>
			)}
			<View style={{ flexDirection: "row", gap: space.s }}>
				<View style={{ flex: 1 }}>
					<Field
						label={`Line ${n} quantity`}
						value={l.quantity}
						onChangeText={(v) => onChange({ quantity: v })}
						keyboardType="decimal-pad"
						maxLength={12}
						testID={`quote-line-qty-${n}`}
					/>
				</View>
				{book ? null : (
					<View style={{ flex: 1 }}>
						<Field
							label={`Line ${n} unit`}
							value={l.unit}
							onChangeText={(v) => onChange({ unit: v })}
							maxLength={20}
							placeholder="hour"
							testID={`quote-line-unit-${n}`}
						/>
					</View>
				)}
			</View>
			<View style={{ flexDirection: "row", gap: space.s }}>
				{book ? null : (
					<View style={{ flex: 1 }}>
						<Field
							label={`Line ${n} price each`}
							value={l.priceText}
							onChangeText={(v) => onChange({ priceText: v })}
							keyboardType="decimal-pad"
							maxLength={16}
							testID={`quote-line-price-${n}`}
						/>
					</View>
				)}
				<View style={{ flex: 1 }}>
					<Field
						label={`Line ${n} markup percent`}
						value={l.markupText}
						onChangeText={(v) => onChange({ markupText: v })}
						keyboardType="decimal-pad"
						maxLength={7}
						placeholder="0"
						testID={`quote-line-markup-${n}`}
					/>
				</View>
			</View>
			<Button label={`Take out line ${n}`} kind="ghost" icon="trash-outline" onPress={onRemove} testID={`quote-line-remove-${n}`} />
		</Card>
	);
}

function useSearch<T>(visible: boolean, load: (q: string) => Promise<T[]>) {
	const [q, setQ] = useState("");
	const [items, setItems] = useState<T[] | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const loadRef = useRef(load);
	loadRef.current = load;
	const run = useCallback((words: string) => {
		setProblem(null);
		loadRef
			.current(words)
			.then(setItems)
			.catch((e) => setProblem(refusalWords(e)));
	}, []);
	useEffect(() => {
		if (!visible) return;
		const timer = setTimeout(() => run(q), 250);
		return () => clearTimeout(timer);
	}, [visible, q, run]);
	return { q, setQ, items, problem };
}

function ContactSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (c: ContactSummary) => void }) {
	const { api } = useSession();
	const s = useSearch(visible, async (q) => (await api.contacts(q.trim() || undefined)).contacts.slice(0, 20));
	return (
		<Sheet visible={visible} title="Who is the estimate for?" onClose={onClose}>
			<Field label="Search contacts" value={s.q} onChangeText={s.setQ} autoCapitalize="words" testID="quote-contact-search" />
			{s.problem ? <Notice text={s.problem} tone="danger" /> : null}
			{s.items?.length === 0 ? <Txt muted>No contact matches. Add them on the computer or from a call first.</Txt> : null}
			{s.items?.map((c, i) => (
				<Row
					key={c.id}
					divider={i > 0}
					icon="person-outline"
					title={displayName(c.name, c.phone)}
					detail={c.email}
					onPress={() => onPick(c)}
					testID={`quote-contact-${c.id}`}
				/>
			))}
			<Button label="Cancel" kind="secondary" onPress={onClose} />
		</Sheet>
	);
}

function PriceBookSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (i: PriceBookItem) => void }) {
	const { api } = useSession();
	const s = useSearch(visible, async (q) => (await api.quotePriceBook(q)).items);
	return (
		<Sheet
			visible={visible}
			title="Add from the price book"
			detail="Prices come from the price book on the computer. You set the quantity and any markup."
			onClose={onClose}
		>
			<Field label="Search the price book" value={s.q} onChangeText={s.setQ} testID="quote-book-search" />
			{s.problem ? <Notice text={s.problem} tone="danger" /> : null}
			{s.items?.length === 0 ? <Txt muted>Nothing matches. Prices are added to the price book on the computer.</Txt> : null}
			{s.items?.map((i, n) => (
				<Row
					key={i.code}
					divider={n > 0}
					icon="pricetag-outline"
					title={`${i.code} · ${formatMoney(i.price)} per ${i.unit}`}
					detail={i.description}
					onPress={() => onPick(i)}
					testID={`quote-book-${i.code}`}
				/>
			))}
			<Button label="Cancel" kind="secondary" onPress={onClose} />
		</Sheet>
	);
}

function TemplatesSheet({
	visible,
	onClose,
	onPick,
}: {
	visible: boolean;
	onClose: () => void;
	onPick: (t: { name: string; title: string; terms: string; lines: DraftLine[] }) => void;
}) {
	const { api } = useSession();
	const [list, setList] = useState<QuoteTemplate[] | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [removed, setRemoved] = useState<string | null>(null);
	const [removing, setRemoving] = useState<string | null>(null);
	const load = useCallback(() => {
		setProblem(null);
		api
			.quoteTemplates()
			.then((r) => setList(r.templates))
			.catch((e) => setProblem(refusalWords(e)));
	}, [api]);
	useEffect(() => {
		if (!visible) return;
		setRemoved(null);
		load();
	}, [visible, load]);
	const pick = async (id: string) => {
		try {
			onPick(await api.quoteTemplate(id));
		} catch (e) {
			setProblem(refusalWords(e));
		}
	};
	// A template is put away, never deleted: estimates made from it keep their own lines.
	const remove = async (t: QuoteTemplate) => {
		setProblem(null);
		setRemoving(t.id);
		try {
			await api.archiveQuoteTemplate(t.id);
			setRemoved(`Template ${t.name} removed.`);
			load();
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setRemoving(null);
		}
	};
	return (
		<Sheet visible={visible} title="Start from a template" detail="Price book lines come at today's price." onClose={onClose}>
			{problem ? <Notice text={problem} tone="danger" /> : null}
			{removed ? <Notice text={removed} tone="good" testID="quote-template-removed" /> : null}
			{list?.length === 0 ? <Txt muted>No templates yet. Save one from an estimate's page.</Txt> : null}
			{list?.map((t, i) => (
				<View key={t.id}>
					<Row
						divider={i > 0}
						icon="copy-outline"
						title={t.name}
						detail={`${t.title} · ${t.lines} ${t.lines === 1 ? "line" : "lines"}`}
						onPress={() => void pick(t.id)}
						testID={`quote-template-${t.id}`}
					/>
					<Button
						label={`Remove template ${t.name}`}
						kind="ghost"
						icon="trash-outline"
						onPress={() => void remove(t)}
						busy={removing === t.id}
						testID={`quote-template-remove-${t.id}`}
					/>
				</View>
			))}
			<Button label="Cancel" kind="secondary" onPress={onClose} />
		</Sheet>
	);
}

function DraftSheet({ visible, onClose, onTake }: { visible: boolean; onClose: () => void; onTake: (d: QuoteDraft) => void }) {
	const { api } = useSession();
	const [words, setWords] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const [draft, setDraft] = useState<QuoteDraft | null>(null);
	const ask = async () => {
		setProblem(null);
		setDraft(null);
		setBusy(true);
		try {
			setDraft(await api.draftQuote(words));
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(false);
		}
	};
	const close = () => {
		setDraft(null);
		setProblem(null);
		onClose();
	};
	return (
		<Sheet
			visible={visible}
			title="Draft it for me"
			detail="Describe the job. Lines come only from your price book; anything else comes back needing a price from you."
			onClose={close}
		>
			<Field
				label="The job, in your words"
				value={words}
				onChangeText={setWords}
				multiline
				maxLength={2000}
				placeholder="A 12 by 16 cedar deck with aluminum railing and three steps"
				testID="quote-draft-words"
			/>
			<View style={{ flexDirection: "row", alignItems: "center", gap: space.s }}>
				<HoldToTalk
					size="composer"
					testID="quote-draft-mic"
					onHeard={(w) => setWords((old) => (old.trim() ? `${old.trim()} ${w}` : w))}
					onProblem={setProblem}
					onTap={() => setProblem("Hold the mic while you talk, then let go.")}
				/>
				<Button
					label="Draft the lines"
					icon="sparkles-outline"
					onPress={() => void ask()}
					busy={busy}
					disabled={words.trim().length < 3}
					style={{ flex: 1 }}
					testID="quote-draft-go"
				/>
			</View>
			{problem ? <Notice text={problem} tone="danger" testID="quote-draft-problem" /> : null}
			{draft ? (
				<View style={{ gap: space.s }} testID="quote-draft-result">
					<Txt variant="heading">{draft.title}</Txt>
					{draft.lines.length === 0 ? <Txt muted>No lines matched the price book.</Txt> : null}
					{draft.lines.map((l, i) => (
						<Txt key={`${i}_${l.item_code ?? l.description}`} testID={`quote-draft-line-${i + 1}`}>
							{l.status === "needs_price"
								? `${l.quantity} × ${l.description} (needs a price)`
								: `${l.quantity} ${l.unit} × ${l.item_code} at ${formatMoney(l.book_price)}`}
						</Txt>
					))}
					{draft.questions.map((q) => (
						<Txt key={q} muted>{`Question: ${q}`}</Txt>
					))}
					<Txt variant="small" muted>
						{draft.note}
					</Txt>
					<Button
						label="Use these lines"
						kind="good"
						icon="checkmark"
						onPress={() => {
							onTake(draft);
							setDraft(null);
							setWords("");
						}}
						disabled={draft.lines.length === 0}
						testID="quote-draft-take"
					/>
				</View>
			) : null}
			<Button label="Cancel" kind="secondary" onPress={close} />
		</Sheet>
	);
}
