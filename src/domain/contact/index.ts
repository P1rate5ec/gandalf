export { dedupeKey } from "./dedupe.js";
export { formatEmailForSpeech, normalizeEmail } from "./email.js";
export {
	formatAddressForSpeech,
	normalizeAddress,
	normalizeName,
} from "./name_address.js";
export {
	formatPhoneForSpeech,
	type NormalizedPhone,
	normalizePhone,
} from "./phone.js";
export { parsePreferredContactMethod } from "./preferred_method.js";
export { buildCallerDetailsReadBack, type CallerDetails } from "./read_back.js";
export {
	type ContactError,
	PREFERRED_CONTACT_METHODS,
	type PreferredContactMethod,
} from "./types.js";
