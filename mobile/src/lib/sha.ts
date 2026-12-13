import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from "expo-crypto";

/** SHA-256 of a UTF-8 string, lowercase hex. Used to tell the computer which bytes were shown. */
export async function sha256Hex(text: string): Promise<string> {
	const hex = await digestStringAsync(CryptoDigestAlgorithm.SHA256, text, {
		encoding: CryptoEncoding.HEX,
	});
	return hex.toLowerCase();
}
