import { payLinkHostsOf } from "./link_hosts.js";
import type {
	CheckoutRequest,
	CheckoutSession,
	PaymentFailure,
	PaymentPort,
	PaymentResult,
} from "./port.js";

/** An in-memory payment provider for tests and the practice drive. No network, no money. */
export class FakePayments implements PaymentPort {
	readonly provider = "fake";
	readonly link_hosts = payLinkHostsOf("fake");
	readonly created: CheckoutRequest[] = [];
	readonly expired: string[] = [];
	/** Failures handed out before the next successes, first in first out. */
	failNext: PaymentFailure[] = [];
	private n = 0;

	async createCheckout(
		request: CheckoutRequest,
	): Promise<PaymentResult<CheckoutSession>> {
		const code = this.failNext.shift();
		if (code !== undefined) return { ok: false, code };
		this.created.push(request);
		this.n++;
		const session_id = `cs_fake_${String(this.n).padStart(4, "0")}`;
		return {
			ok: true,
			value: {
				session_id,
				url: `https://pay.example.test/c/${session_id}`,
				expires_at: request.expires_at,
			},
		};
	}

	async expireCheckout(session_id: string): Promise<PaymentResult<null>> {
		const code = this.failNext.shift();
		if (code !== undefined) return { ok: false, code };
		this.expired.push(session_id);
		return { ok: true, value: null };
	}
}
