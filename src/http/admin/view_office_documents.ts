import { sentenceCase } from "../../domain/design/owner_words.js";
import type { TaxStatus } from "../../domain/office/vocabulary.js";
import { taxWords } from "../../domain/office/wording.js";
import {
	formatBpsForSpeech,
	formatMoneyForSpeech,
} from "../../domain/pricing/index.js";
import type { PricedLine } from "../../services/office/lines.js";
import { ENTERED } from "../../services/office/owner_words.js";
import { col, label, said, table } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { percent } from "./view_office_common.js";

export const LINES_HELP =
	"One line each. From the price book: CODE | quantity | markup percent. Your own price: what | quantity | unit | price | standard or exempt | markup percent.";

/** What two lines look like, in the empty box: one from the price book, one of the owner's own. */
export const LINES_EXAMPLE =
	"DECK | 120\nLabour | 10 | hour | 85.00 | standard";

/** Lines and totals, as every priced document shows them. */

export interface DocumentAmounts {
	readonly currency: string;
	readonly subtotal_minor: number;
	readonly tax_status: TaxStatus;
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	readonly total_minor: number;
}

export function linesTable(
	lines: readonly PricedLine[],
	amounts: DocumentAmounts,
	fmt: Formatter,
): SafeHtml {
	return table(
		"Lines",
		[
			col("What", "text"),
			col("Quantity", "num"),
			col("Unit price", "num"),
			col("Markup", "num"),
			col("Amount", "num"),
			col("Tax", "label"),
			col("Price from", "label"),
			col("Your words", "text"),
		],
		lines.map((l) => ({
			cells: [
				said(l.description),
				`${l.quantity} ${l.unit}`,
				fmt.money(l.unit_minor, amounts.currency),
				percent(l.markup_bps),
				fmt.money(l.amount_minor, amounts.currency),
				label(l.tax_class),
				label(l.price_source),
				l.owner_words === ENTERED ? "Typed by you" : said(l.owner_words),
			],
		})),
		"No lines.",
	);
}

export function totalsList(amounts: DocumentAmounts, fmt: Formatter): SafeHtml {
	const tax =
		amounts.tax_status === "added"
			? `${fmt.money(amounts.tax_minor, amounts.currency)}${amounts.tax_rate_bps === null ? "" : ` (${formatBpsForSpeech(amounts.tax_rate_bps)})`}`
			: sentenceCase(taxWords(amounts.tax_status));
	return html`<dl class="facts"><div><dt>Subtotal</dt><dd>${fmt.money(amounts.subtotal_minor, amounts.currency)}</dd></div><div><dt>Tax</dt><dd>${tax}</dd></div><div><dt>Total</dt><dd>${fmt.money(amounts.total_minor, amounts.currency)}${amounts.tax_status === "unknown" ? ", tax not included" : ""}</dd></div></dl>`;
}

/** A plain page to print: what a customer sees, so no cost, no source and no owner's words. */
export function printPage(input: {
	readonly business: string | undefined;
	readonly heading: string;
	readonly title: string;
	readonly customer: string | null;
	readonly facts: readonly (readonly [string, string])[];
	readonly notes: string | null;
	readonly lines: readonly PricedLine[];
	readonly amounts: DocumentAmounts;
	/** Deposits taken off before the total, and money already received. */
	readonly credited_minor?: number;
	readonly paid_minor?: number;
	readonly footer: string;
}): SafeHtml {
	const { amounts, currency } = { ...input, currency: input.amounts.currency };
	const money = (minor: number) => formatMoneyForSpeech(minor, currency);
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${input.heading}</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; color: #111; background: #fff; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; }
h1 { font-size: 1.5rem; margin: 0; } h2 { font-size: 1.1rem; font-weight: 600; }
table { width: 100%; border-collapse: collapse; margin: 1.5rem 0; }
th, td { text-align: left; padding: .5rem .4rem; border-bottom: 1px solid #ccc; vertical-align: top; }
.n { text-align: right; white-space: nowrap; } tfoot td { border: 0; } tfoot tr:last-child td { font-weight: 700; border-top: 2px solid #111; }
.pre { white-space: pre-wrap; }
</style>
</head>
<body>
${input.business === undefined ? "" : html`<p>${input.business}</p>`}
<h1>${input.heading}</h1>
<h2>${input.title}</h2>
${input.customer === null ? "" : html`<p>For ${input.customer}</p>`}
${input.facts.map(([name, value]) => html`<p>${name}: ${value}</p>`)}
<table>
<thead><tr><th scope="col">What</th><th scope="col" class="n">Quantity</th><th scope="col" class="n">Amount (${currency})</th></tr></thead>
<tbody>${input.lines.map((l) => html`<tr><td>${l.description}</td><td class="n">${l.quantity} ${l.unit}</td><td class="n">${money(l.amount_minor)}</td></tr>`)}</tbody>
<tfoot>
<tr><td></td><td class="n">Subtotal</td><td class="n">${money(amounts.subtotal_minor)}</td></tr>
${amounts.tax_status === "added" && amounts.tax_minor !== null ? html`<tr><td></td><td class="n">Tax${amounts.tax_rate_bps === null ? "" : ` ${formatBpsForSpeech(amounts.tax_rate_bps)}`}</td><td class="n">${money(amounts.tax_minor)}</td></tr>` : ""}
${(input.credited_minor ?? 0) === 0 ? "" : html`<tr><td></td><td class="n">Deposits already invoiced</td><td class="n">-${money(input.credited_minor ?? 0)}</td></tr>`}
<tr><td></td><td class="n">Total</td><td class="n">${money(amounts.total_minor)} ${currency}</td></tr>
${(input.paid_minor ?? 0) === 0 ? "" : html`<tr><td></td><td class="n">Received</td><td class="n">${money(input.paid_minor ?? 0)}</td></tr><tr><td></td><td class="n">Still open</td><td class="n">${money(amounts.total_minor - (input.paid_minor ?? 0))} ${currency}</td></tr>`}
</tfoot>
</table>
<p>${amounts.tax_status === "unknown" ? "Tax is not included in this total." : amounts.tax_status === "included" ? "Tax is included in the prices." : "Tax is included in this total."}</p>
${input.notes === null ? "" : html`<p class="pre">${input.notes}</p>`}
<p>${input.footer}</p>
</body>
</html>
`;
}
