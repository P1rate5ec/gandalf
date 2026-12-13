import type { ApiFailure, ApiResult } from "../oauth/port.js";
import type { QboInvoice, QuickBooksPort } from "./port.js";

/** An in-memory QuickBooks company for tests and the practice drive. */
export class FakeQuickBooks implements QuickBooksPort {
	name = "Practice Company";
	invoices: QboInvoice[] = [];
	readonly calls: string[] = [];
	failNext: ApiFailure[] = [];

	private fail<T>(name: string): ApiResult<T> | undefined {
		this.calls.push(name);
		const code = this.failNext.shift();
		return code === undefined ? undefined : { ok: false, code };
	}

	async companyName() {
		return (
			this.fail<string>("companyName") ?? {
				ok: true as const,
				value: this.name,
			}
		);
	}
	async openInvoices() {
		return (
			this.fail<QboInvoice[]>("openInvoices") ?? {
				ok: true as const,
				value: [...this.invoices],
			}
		);
	}
}
