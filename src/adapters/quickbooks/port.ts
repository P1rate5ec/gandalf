import type { AccessToken, ApiResult } from "../oauth/port.js";

/*
 * QuickBooks Online, as Gandalf may use it (D-157): the company's name, and its open invoices with
 * balances, read only. Amounts come as the API's decimals; src/domain/pricing makes them minor units.
 * Gandalf never writes to QuickBooks and never asks it to email anyone.
 */

export interface QboInvoice {
	readonly id: string;
	readonly number: string | null;
	readonly customer_name: string | null;
	readonly customer_email: string | null;
	/** YYYY-MM-DD as QuickBooks gives it (the company's own calendar date). */
	readonly txn_on: string | null;
	readonly due_on: string | null;
	/** The API's JSON numbers, unconverted. */
	readonly total: unknown;
	readonly balance: unknown;
	readonly currency: string | null;
}

export interface QuickBooksPort {
	companyName(): Promise<ApiResult<string>>;
	openInvoices(): Promise<ApiResult<QboInvoice[]>>;
}

export type QuickBooksFactory = (
	token: AccessToken,
	where: { realm_id: string; environment: "sandbox" | "production" },
) => QuickBooksPort;
