import {
	type FetchImpl,
	failureOf,
	field,
	request,
	text,
} from "../oauth/http.js";
import type { AccessToken, ApiResult } from "../oauth/port.js";
import type { QboInvoice, QuickBooksPort } from "./port.js";

/*
 * QuickBooks Online Accounting API v3 over HTTPS (sources in docs/research/2026-12-13-connections.md):
 * base https://sandbox-quickbooks.api.intuit.com or https://quickbooks.api.intuit.com, the query
 * endpoint GET /v3/company/<realmId>/query with `select * from Invoice where Balance > '0'` (at most
 * 1000 a page, paged by STARTPOSITION), companyinfo for the name, minorversion=75.
 */

export const QBO_BASE = {
	sandbox: "https://sandbox-quickbooks.api.intuit.com",
	production: "https://quickbooks.api.intuit.com",
} as const;
const MINOR_VERSION = "75";
const PAGE = 1000;
const MAX_PAGES = 10;
const REALM = /^[0-9]{1,30}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const clip = (value: string | null, max: number) =>
	value === null
		? null
		: value
				.replace(/\p{Cc}+/gu, " ")
				.trim()
				.slice(0, max) || null;

export function parseInvoice(json: unknown): QboInvoice | undefined {
	const id = text(json, "Id");
	if (id === null || !/^[0-9A-Za-z-]{1,40}$/.test(id)) return undefined;
	const due = text(json, "DueDate");
	const txn = text(json, "TxnDate");
	return {
		id,
		number: clip(text(json, "DocNumber"), 30),
		customer_name: clip(text(field(json, "CustomerRef"), "name"), 120),
		customer_email: clip(text(field(json, "BillEmail"), "Address"), 254),
		txn_on: txn !== null && DATE.test(txn) ? txn : null,
		due_on: due !== null && DATE.test(due) ? due : null,
		total: field(json, "TotalAmt"),
		balance: field(json, "Balance"),
		currency: (() => {
			const code = text(field(json, "CurrencyRef"), "value");
			return code !== null && /^[A-Z]{3}$/.test(code) ? code : null;
		})(),
	};
}

export class HttpQuickBooks implements QuickBooksPort {
	private readonly base: string;

	constructor(
		private readonly token: AccessToken,
		private readonly realm_id: string,
		environment: "sandbox" | "production",
		private readonly fetchImpl: FetchImpl = fetch,
	) {
		if (!REALM.test(realm_id)) throw new Error("quickbooks: not a company id");
		this.base = `${QBO_BASE[environment]}/v3/company/${realm_id}`;
	}

	private async get<T>(
		path: string,
		read: (json: unknown) => T | undefined,
	): Promise<ApiResult<T>> {
		const sep = path.includes("?") ? "&" : "?";
		const answer = await request(
			this.fetchImpl,
			`${this.base}${path}${sep}minorversion=${MINOR_VERSION}`,
			{
				method: "GET",
				headers: { authorization: `Bearer ${await this.token()}` },
			},
		);
		if (!answer.ok) return answer;
		if (answer.status < 200 || answer.status >= 300)
			return { ok: false, code: failureOf(answer.status) };
		const value = read(answer.json);
		return value === undefined
			? { ok: false, code: "bad_answer" }
			: { ok: true, value };
	}

	companyName() {
		return this.get(
			`/companyinfo/${this.realm_id}`,
			(json) =>
				clip(text(field(json, "CompanyInfo"), "CompanyName"), 120) ?? undefined,
		);
	}

	async openInvoices(): Promise<ApiResult<QboInvoice[]>> {
		const out: QboInvoice[] = [];
		for (let page = 0; page < MAX_PAGES; page++) {
			const query = `select * from Invoice where Balance > '0' STARTPOSITION ${page * PAGE + 1} MAXRESULTS ${PAGE}`;
			const got = await this.get(
				`/query?query=${encodeURIComponent(query)}`,
				(json) => {
					const response = field(json, "QueryResponse");
					if (typeof response !== "object" || response === null)
						return undefined;
					const list = field(response, "Invoice");
					if (list === undefined) return [] as unknown[];
					return Array.isArray(list) ? list : undefined;
				},
			);
			if (!got.ok) return got;
			for (const raw of got.value) {
				const one = parseInvoice(raw);
				if (one !== undefined) out.push(one);
			}
			if (got.value.length < PAGE) return { ok: true, value: out };
		}
		// More than MAX_PAGES pages: what was read is returned; the rest waits for the next read.
		return { ok: true, value: out };
	}
}
