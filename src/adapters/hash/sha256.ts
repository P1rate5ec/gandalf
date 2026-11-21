import { createHash } from "node:crypto";

/**
 * SHA-256 of the text's UTF-8 bytes, as 64 lower-case hex characters. The follow-up
 * engine's claim hasher (ClaimHasher of src/domain/automations/engine/claim_contract.ts):
 * the domain imports no Node built-in, so it is handed this one.
 */
export function sha256Hex(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}
