import type { CarrierProtocol } from "../port.js";
import { endSession, parseRelay, sayToken } from "./relay.js";
import { verifyFormSignature, verifyUpgradeSignature } from "./signature.js";
import { twiml } from "./twiml.js";

/** The auth token is held here for the proof of a request's sender and goes nowhere else. */
export function twilioProtocol(options: {
	readonly auth_token: string;
}): CarrierProtocol {
	const { auth_token: authToken } = options;
	if (authToken.trim() === "")
		throw new TypeError("the carrier's auth token is required");
	return {
		documents: twiml,
		verifyForm: (input) => verifyFormSignature({ authToken, ...input }),
		verifyUpgrade: (input) => verifyUpgradeSignature({ authToken, ...input }),
		parseRelay,
		sayToken,
		endSession,
	};
}
