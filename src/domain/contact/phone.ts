import {
	type CountryCode,
	parsePhoneNumberFromString,
} from "libphonenumber-js";
import { err, ok, type Result } from "../shared/result.js";
import type { ContactError } from "./types.js";

export interface NormalizedPhone {
	e164: string;
	extension: string | null;
}

const EXTENSION_PATTERN = /(?:\bextension|\bext\.?|\bx|#)\s*(\d{1,6})\s*$/i;

function phoneError(
	code: ContactError["code"],
	message: string,
	digits?: string,
): Result<never, ContactError> {
	return err(
		digits === undefined ? { code, message } : { code, message, digits },
	);
}

/** Normalizes spoken or typed phone input. Never guesses a country. */
export function normalizePhone(
	input: string,
	defaultCountry: string | null,
): Result<NormalizedPhone, ContactError> {
	let main = input.trim();
	let extension: string | null = null;
	const extMatch = EXTENSION_PATTERN.exec(main);
	if (extMatch?.[1] !== undefined) {
		extension = extMatch[1];
		main = main.slice(0, extMatch.index).trim();
	}
	if (!/^[+\d\s().-]+$/.test(main) || !/\d/.test(main)) {
		return phoneError(
			"invalid_phone",
			"Phone number must contain digits only.",
		);
	}
	const hasPlus = main.startsWith("+");
	const digits = main.replace(/\D/g, "");
	if (!hasPlus && defaultCountry === null) {
		return phoneError(
			"country_unknown",
			"No country is known for this number; store the digits as given.",
			digits,
		);
	}
	const parsed = hasPlus
		? parsePhoneNumberFromString(main)
		: parsePhoneNumberFromString(
				main,
				defaultCountry?.toUpperCase() as CountryCode,
			);
	if (parsed === undefined || !parsed.isValid()) {
		return phoneError("invalid_phone", "That is not a valid phone number.");
	}
	return ok({ e164: parsed.number, extension });
}

/** Digits grouped for a voice read-back; accepts E.164 or loose digits. */
export function formatPhoneForSpeech(e164OrDigits: string): string {
	const international = e164OrDigits.trim().startsWith("+");
	let digits = e164OrDigits.replace(/\D/g, "");
	const group = (value: string, sizes: number[]): string => {
		const parts: string[] = [];
		let index = 0;
		for (const size of sizes) {
			if (index >= value.length) break;
			parts.push(value.slice(index, index + size));
			index += size;
		}
		if (index < value.length) parts.push(value.slice(index));
		return parts.map((part) => part.split("").join(" ")).join(", ");
	};
	if (international) {
		if (digits.startsWith("1") && digits.length === 11) {
			return group(digits.slice(1), [3, 3, 4]);
		}
		return `plus ${group(digits, [3, 3, 3, 3, 3, 3])}`;
	}
	if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
	if (digits.length === 10) return group(digits, [3, 3, 4]);
	return group(digits, [3, 3, 3, 3, 3, 3]);
}
