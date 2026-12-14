/**
 * A currency's minor unit: how many decimal places one integer minor unit stands for (CAD 2,
 * JPY 0, KWD 3), from the platform's currency data (Intl, CLDR). Amounts stay integer minor units
 * everywhere (invariant 4); this only turns them into decimal words, exactly, by integer
 * arithmetic, never through a float.
 */

const CODE = /^[A-Z]{3}$/;

/** undefined: not an ISO 4217 code the platform knows. */
export function minorDigits(currency: string): number | undefined {
	if (!CODE.test(currency)) return undefined;
	try {
		const format = new Intl.NumberFormat("en", {
			style: "currency",
			currency,
			currencyDisplay: "code",
		});
		const digits = format.resolvedOptions().maximumFractionDigits;
		// An unknown but well-formed code (XYZ) still formats, with the default of 2 digits:
		// only a code the platform names is trusted.
		const named = new Intl.DisplayNames(["en"], {
			type: "currency",
			fallback: "none",
		}).of(currency);
		return named === undefined ||
			digits === undefined ||
			!Number.isInteger(digits)
			? undefined
			: digits;
	} catch {
		return undefined;
	}
}

/** "2500.01" for 250001 CAD, "500" for 500 JPY, "1.234" for 1234 KWD; undefined if not money. */
export function minorToDecimal(
	minor: number,
	currency: string,
): string | undefined {
	const digits = minorDigits(currency);
	if (digits === undefined || !Number.isSafeInteger(minor)) return undefined;
	const sign = minor < 0 ? "-" : "";
	const abs = BigInt(Math.abs(minor));
	if (digits === 0) return `${sign}${abs}`;
	const unit = 10n ** BigInt(digits);
	return `${sign}${abs / unit}.${String(abs % unit).padStart(digits, "0")}`;
}

/**
 * The office's payment parser reads an amount as decimal words with at most two decimals and keeps
 * hundredths (parseDecimalMoney), so only a currency whose minor unit is a hundredth can be handed
 * to it as words without being rescaled (FL-165).
 */
export const OFFICE_LEDGER_DIGITS = 2;

/**
 * An amount in integer minor units as the office ledger's decimal words ("2500.01" for 250001 CAD);
 * undefined when the currency's minor unit is not a hundredth (JPY, KWD) or it is not money. The
 * one place the phone's minor units become the office's words (invariant 4, review n3).
 */
export function officeLedgerDecimal(
	minor: number,
	currency: string,
): string | undefined {
	return minorDigits(currency) === OFFICE_LEDGER_DIGITS
		? minorToDecimal(minor, currency)
		: undefined;
}

/**
 * An amount for a report or a brief (D-167): "CAD 2,500.01", "JPY 500", exactly, with thousands
 * grouped; "CAD 250001 (minor units)" when the currency is not one the platform knows, never a guess.
 */
export function reportMoneyText(minor: number, currency: string): string {
	const decimal = minorToDecimal(minor, currency);
	if (decimal === undefined) return `${currency} ${minor} (minor units)`;
	const [whole = "", fraction] = decimal.replace("-", "").split(".");
	const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	return `${minor < 0 ? "-" : ""}${currency} ${grouped}${fraction === undefined ? "" : `.${fraction}`}`;
}
