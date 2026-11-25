import type {
	Age,
	CurrencyMoney,
	MoneyView,
	Sum,
	Total,
} from "../../services/office/money.js";
import { AGES } from "../../services/office/money.js";
import {
	block,
	col,
	note,
	pagehead,
	pill,
	stack,
	table,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";

/** Who owes what, by age; what is out; what was invoiced and received. Reads only. */

const AGE_WORDS: Readonly<Record<Age, string>> = {
	not_due: "Not due yet",
	days_1_30: "1 to 30 days late",
	days_31_60: "31 to 60",
	days_61_90: "61 to 90",
	days_over_90: "Over 90",
};

export function moneyPage(view: MoneyView, fmt: Formatter): SafeHtml {
	return page({
		title: "Money",
		active: "/money",
		fmt,
		body: html`${pagehead({
			eyebrow: "Office",
			title: "Money",
			lede: "Added up from the invoices, estimates, change orders and payments on record, one currency at a time.",
		})}
${view.has_seeded ? note("Some of this is fictional test data.") : ""}
${view.month === null ? note("No business timezone is configured, so there is no month to add up.") : ""}
${view.currencies.length === 0 ? html`<p class="note">Nothing on record yet.</p>` : ""}
${view.currencies.map((c) => section(c, fmt))}`,
	});
}

function section(c: CurrencyMoney, fmt: Formatter): SafeHtml {
	const money = (minor: Sum) =>
		minor === null ? "too large to add up" : fmt.money(minor, c.currency);
	const amount = (t: Total) =>
		stack(
			money(t.minor),
			t.tax_unknown === 0
				? `${t.count}`
				: `${t.count}, tax not included on ${t.tax_unknown}`,
		);
	return html`${block(
		c.currency,
		html`<dl class="facts"><div><dt>Owed to us</dt><dd>${money(c.owed_total)}</dd></div><div><dt>Estimates out</dt><dd>${amount(c.estimates_out)}</dd></div><div><dt>Invoiced this month</dt><dd>${c.invoiced_this_month === null ? "-" : amount(c.invoiced_this_month)}</dd></div><div><dt>Received this month</dt><dd>${c.invoiced_this_month === null ? "-" : money(c.received_this_month)}</dd></div></dl>`,
	)}
${table(
	`Owed to us, ${c.currency}`,
	[
		col("Customer", "text"),
		...AGES.map((age) => col(AGE_WORDS[age], "num")),
		col("Total", "num"),
	],
	c.debtors.map((d) => ({
		cells: [
			html`<a href="/contacts/${d.contact_id}">${d.contact_name ?? "-"}</a> ${d.disputed ? pill("disputed", "copper") : ""} ${d.invoices.map((i) => html`<a href="/invoices/${i.id}">no. ${i.number}</a> `)}`,
			...AGES.map((age) => money(d.by_age[age])),
			money(d.total),
		],
	})),
	"Nobody owes anything.",
)}
${table(
	`Agreed change orders not invoiced, ${c.currency}`,
	[col("Job · Customer", "text"), col("Amount", "num")],
	c.unbilled.map((u) => ({
		cells: [
			html`<a href="/jobs/${u.job_id}">the job</a> ${u.contact_name ?? "-"}`,
			amount(u.orders),
		],
	})),
	"None.",
)}`;
}
