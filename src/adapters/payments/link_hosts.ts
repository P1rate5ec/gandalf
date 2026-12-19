/*
 * The hosts each payment provider's hosted checkout pages live on (FL-410). The written-draft
 * check (D-179) lets such an address through only on a message that carries an invoice's pay link
 * and only where it is exactly the address stored for that link; any other link is still flagged.
 * A provider not named here has no allowed host: its links are flagged (fail closed).
 */
export const PAY_LINK_HOSTS: Readonly<Record<string, readonly string[]>> = {
	stripe: ["checkout.stripe.com"],
	fake: ["pay.example.test"],
};

/** The checkout hosts of one provider; none for a provider not known here. */
export const payLinkHostsOf = (provider: string): readonly string[] =>
	Object.hasOwn(PAY_LINK_HOSTS, provider)
		? (PAY_LINK_HOSTS[provider] ?? [])
		: [];
