import { and, count, eq, isNull } from "drizzle-orm";
import { connectionDrafts, connectionInvoices } from "../../db/schema.js";
import {
	CATALOG,
	CONNECTIONS,
	type ConnectionName,
	grantedUses,
	type ShownState,
	shownState,
} from "../../domain/connections/index.js";
import type { ServiceDeps } from "../deps.js";
import { connectionRows } from "./records.js";

/*
 * What the phone and the desktop page show of each connection (D-157): its state, account, uses
 * (each on or off, and whether the grant allows it), the scopes granted, the last read and how to
 * connect it on the computer. No token, no secret, no customer's data.
 */

export interface UseView {
	readonly key: string;
	readonly title: string;
	readonly plain: string;
	readonly on: boolean;
	/** False: the grant does not cover it; connecting again with it ticked is needed. */
	readonly granted: boolean;
}

export interface ConnectionView {
	readonly name: ConnectionName;
	readonly title: string;
	readonly about: string;
	readonly state: ShownState;
	readonly account: string | null;
	readonly uses: readonly UseView[];
	readonly scopes: readonly string[];
	readonly settings: {
		readonly gmail_label: string | null;
		readonly calendars: readonly string[];
		readonly write_calendar: string | null;
		readonly environment: "sandbox" | "production" | null;
		/** Google reviews: the business picked (D-167). */
		readonly business: string | null;
	};
	readonly connected_at: Date | null;
	readonly last_sync_at: Date | null;
	readonly last_sync: "ok" | "failed" | "never";
	readonly last_sync_note: string | null;
	readonly connect_command: string;
	readonly waiting: number;
}

export async function connectionViews(
	deps: ServiceDeps,
): Promise<ConnectionView[]> {
	const rows = await connectionRows(deps.db);
	const waiting = await deps.db
		.select({ connection: connectionDrafts.connection, n: count() })
		.from(connectionDrafts)
		.where(
			and(
				eq(connectionDrafts.state, "waiting"),
				isNull(connectionDrafts.decidedAt),
			),
		)
		.groupBy(connectionDrafts.connection);
	const waitingOf = new Map(waiting.map((w) => [w.connection, Number(w.n)]));
	return CONNECTIONS.map((name) => {
		const spec = CATALOG[name];
		const row = rows.get(name);
		const state = shownState(row);
		const live = state !== "not_connected" && row !== undefined;
		const granted = live ? grantedUses(name, row.granted_scopes) : [];
		return {
			name,
			title: spec.title,
			about: spec.about,
			state,
			account: live ? row.account : null,
			uses: spec.uses.map((u) => ({
				key: u.key,
				title: u.title,
				plain: u.plain,
				on: live && row.uses.includes(u.key),
				granted: granted.includes(u.key),
			})),
			scopes: live ? [...row.granted_scopes] : [],
			settings: {
				gmail_label: live
					? (row.settings.gmail_label_name ?? row.settings.gmail_label ?? null)
					: null,
				calendars: live ? [...(row.settings.calendars ?? [])] : [],
				write_calendar: live
					? (row.settings.write_calendar_name ??
						row.settings.write_calendar ??
						null)
					: null,
				environment: live ? (row.settings.environment ?? null) : null,
				business: live
					? (row.settings.business_location_name ??
						row.settings.business_location ??
						null)
					: null,
			},
			connected_at: live ? row.connected_at : null,
			last_sync_at: live ? row.last_sync_at : null,
			last_sync:
				!live || row.last_sync_outcome === null
					? "never"
					: row.last_sync_outcome,
			last_sync_note: live ? row.last_sync_note : null,
			connect_command: spec.command,
			waiting: waitingOf.get(name) ?? 0,
		};
	});
}

export interface QuickBooksInvoiceView {
	readonly id: string;
	readonly number: string | null;
	readonly customer: string | null;
	readonly balance_minor: number;
	readonly total_minor: number;
	readonly currency: string;
	readonly due_on: string | null;
	readonly overdue: boolean;
}

/** The open invoices read from QuickBooks, soonest due first, with "overdue" by the business's date. */
export async function quickBooksInvoices(
	deps: ServiceDeps,
): Promise<{ invoices: QuickBooksInvoiceView[]; as_of: Date | null }> {
	const rows = await deps.db
		.select()
		.from(connectionInvoices)
		.orderBy(connectionInvoices.dueOn)
		.limit(500);
	const zone = deps.config.locale.timezone ?? "UTC";
	const today = new Intl.DateTimeFormat("en-CA", {
		timeZone: zone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(deps.clock.now());
	let as_of: Date | null = null;
	const invoices = rows.map((r) => {
		if (as_of === null || r.seenAt > as_of) as_of = r.seenAt;
		return {
			id: r.id,
			number: r.number,
			customer: r.customerName,
			balance_minor: r.balanceMinor,
			total_minor: r.totalMinor,
			currency: r.currency,
			due_on: r.dueOn,
			overdue: r.dueOn !== null && r.dueOn < today,
		};
	});
	return { invoices, as_of };
}
