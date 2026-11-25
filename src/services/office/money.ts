import { and, eq, gte, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import {
	changeOrders,
	contacts,
	estimates,
	invoices,
	jobs,
	payments,
} from "../../db/schema.js";
import { sumMinor } from "../../domain/pricing/index.js";
import type { ServiceDeps } from "../deps.js";
import { monthOf } from "./days.js";
import { OWED } from "./invoices.js";

/*
 * Who owes what, and what is out. Computed from the rows each time, nothing stored. One
 * section per currency: two currencies are never added up. A sum that does not fit is shown
 * as unknown (null), never rounded.
 */

export const AGES = [
	"not_due",
	"days_1_30",
	"days_31_60",
	"days_61_90",
	"days_over_90",
] as const;
export type Age = (typeof AGES)[number];

export type Sum = number | null;
export interface Total {
	readonly count: number;
	readonly minor: Sum;
	/** How many of them say tax is not included. */
	readonly tax_unknown: number;
}

export interface Debtor {
	readonly contact_id: string;
	readonly contact_name: string | null;
	readonly by_age: Readonly<Record<Age, Sum>>;
	readonly total: Sum;
	readonly disputed: boolean;
	readonly invoices: readonly {
		id: string;
		number: number;
		due_minor: number;
	}[];
}

export interface UnbilledJob {
	readonly job_id: string;
	readonly contact_name: string | null;
	readonly orders: Total;
}

export interface CurrencyMoney {
	readonly currency: string;
	readonly owed: Readonly<Record<Age, Sum>>;
	readonly owed_total: Sum;
	readonly debtors: readonly Debtor[];
	readonly estimates_out: Total;
	readonly unbilled: readonly UnbilledJob[];
	/** null: no business timezone, so there is no month. */
	readonly invoiced_this_month: Total | null;
	readonly received_this_month: Sum;
}

export interface MoneyView {
	readonly at: Date;
	readonly month: { readonly start: Date; readonly end: Date } | null;
	readonly currencies: readonly CurrencyMoney[];
	/** True when a row of the fictional test data is counted. */
	readonly has_seeded: boolean;
}

const DAY_MS = 86_400_000;

/** By whole days past the end of the due day. */
export function ageOf(due_at: Date | null, now: Date): Age {
	if (due_at === null || due_at > now) return "not_due";
	const days = Math.floor((now.getTime() - due_at.getTime()) / DAY_MS) + 1;
	if (days <= 30) return "days_1_30";
	if (days <= 60) return "days_31_60";
	return days <= 90 ? "days_61_90" : "days_over_90";
}

const total = (rows: readonly { minor: number; tax: string }[]): Total => ({
	count: rows.length,
	minor: sumMinor(rows.map((r) => r.minor)),
	tax_unknown: rows.filter((r) => r.tax === "unknown").length,
});
const noAges = (): Record<Age, Sum> => ({
	not_due: 0,
	days_1_30: 0,
	days_31_60: 0,
	days_61_90: 0,
	days_over_90: 0,
});

export async function moneyView(deps: ServiceDeps): Promise<MoneyView> {
	const { db } = deps;
	const now = deps.clock.now();
	const month = monthOf(deps, now) ?? null;
	const owed = await db
		.select({ row: invoices, name: contacts.fullName })
		.from(invoices)
		.innerJoin(contacts, eq(contacts.id, invoices.contactId))
		.where(inArray(invoices.state, [...OWED]));
	const out = await db
		.select()
		.from(estimates)
		.where(eq(estimates.state, "sent"));
	const orders = await db
		.select({ row: changeOrders, name: contacts.fullName })
		.from(changeOrders)
		.innerJoin(jobs, eq(jobs.id, changeOrders.jobId))
		.innerJoin(contacts, eq(contacts.id, jobs.contactId))
		.where(
			and(eq(changeOrders.state, "accepted"), isNull(changeOrders.invoiceId)),
		);
	const issued =
		month === null
			? []
			: await db
					.select()
					.from(invoices)
					.where(
						and(
							isNotNull(invoices.issuedAt),
							gte(invoices.issuedAt, month.start),
							lt(invoices.issuedAt, month.end),
							ne(invoices.state, "void"),
						),
					);
	const received =
		month === null
			? []
			: await db
					.select()
					.from(payments)
					.where(
						and(
							gte(payments.receivedAt, month.start),
							lt(payments.receivedAt, month.end),
						),
					);
	const currencies = [
		...new Set(
			[
				...owed.map((o) => o.row),
				...out,
				...orders.map((o) => o.row),
				...issued,
				...received,
			].map((row) => row.currency),
		),
	].sort();
	const doc = (row: { totalMinor: number; taxStatus: string }) => ({
		minor: row.totalMinor,
		tax: row.taxStatus,
	});
	return {
		at: now,
		month,
		has_seeded: [
			...owed.map((o) => o.row),
			...out,
			...orders.map((o) => o.row),
			...issued,
			...received,
		].some((row) => row.isSeeded),
		currencies: currencies.map((currency): CurrencyMoney => {
			const mine = <T extends { currency: string }>(rows: readonly T[]) =>
				rows.filter((row) => row.currency === currency);
			const debtors = debtorsOf(
				owed
					.filter((o) => o.row.currency === currency)
					.map((o) => ({ ...o.row, name: o.name })),
				now,
			);
			return {
				currency,
				owed: Object.fromEntries(
					AGES.map((age) => [age, sumMinor(debtors.map((d) => d.by_age[age]))]),
				) as Record<Age, Sum>,
				owed_total: sumMinor(debtors.map((d) => d.total)),
				debtors,
				estimates_out: total(mine(out).map(doc)),
				unbilled: unbilledOf(
					orders
						.filter((o) => o.row.currency === currency)
						.map((o) => ({ ...o.row, name: o.name })),
				),
				invoiced_this_month:
					month === null ? null : total(mine(issued).map(doc)),
				received_this_month:
					month === null
						? null
						: sumMinor(
								mine(received).map((p) =>
									p.reversesId === null ? p.amountMinor : -p.amountMinor,
								),
							),
			};
		}),
	};
}

type OwedRow = typeof invoices.$inferSelect & { name: string | null };

function debtorsOf(rows: readonly OwedRow[], now: Date): Debtor[] {
	const people = [...new Set(rows.map((row) => row.contactId))];
	return people
		.map((id): Debtor => {
			const own = rows.filter((row) => row.contactId === id);
			const by_age = noAges();
			for (const row of own) {
				const age = ageOf(row.dueAt, now);
				by_age[age] = sumMinor([by_age[age], row.totalMinor - row.paidMinor]);
			}
			return {
				contact_id: id,
				contact_name: own[0]?.name ?? null,
				by_age,
				total: sumMinor(AGES.map((age) => by_age[age])),
				disputed: own.some((row) => row.disputedAt !== null),
				invoices: own
					.map((row) => ({
						id: row.id,
						number: row.number,
						due_minor: row.totalMinor - row.paidMinor,
					}))
					.sort((a, b) => a.number - b.number),
			};
		})
		.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
}

type OrderRow = typeof changeOrders.$inferSelect & { name: string | null };

function unbilledOf(rows: readonly OrderRow[]): UnbilledJob[] {
	return [...new Set(rows.map((row) => row.jobId))].map((job_id) => {
		const own = rows.filter((row) => row.jobId === job_id);
		return {
			job_id,
			contact_name: own[0]?.name ?? null,
			orders: total(
				own.map((row) => ({ minor: row.totalMinor, tax: row.taxStatus })),
			),
		};
	});
}
