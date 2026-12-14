import { AESEncryptionKey, AESKeySize, AESSealedData, aesDecryptAsync, aesEncryptAsync, randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { PhotoUpload } from "../api/types";
import { makeOfflineKit, memoryKit, type OfflineKit } from "./kit";
import { type Cipher, type RawStore, SealedStore, utf8 } from "./store";

// The phone's own offline store (lane field, D-168): sealed files in the app's private documents
// folder, under a key kept in the Keychain / Keystore for this device only (never backed up: the
// app sets allowBackup false, and the key is WHEN_UNLOCKED_THIS_DEVICE_ONLY). The web preview keeps
// everything in memory.

const KEY_NAME = "gandalf.offline.key.v1";
const FOLDER = "gandalf-offline";

/** AES-256-GCM through expo-crypto, the key made once and kept in secure storage. */
export function expoCipher(): Cipher {
	let key: Promise<AESEncryptionKey> | null = null;
	const getKey = () => {
		key ??= (async () => {
			const kept = await SecureStore.getItemAsync(KEY_NAME);
			if (kept && /^[0-9a-f]{64}$/.test(kept)) return AESEncryptionKey.import(kept, "hex");
			const made = await AESEncryptionKey.generate(AESKeySize.AES256);
			await SecureStore.setItemAsync(KEY_NAME, await made.encoded("hex"), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
			return made;
		})();
		key.catch(() => {
			key = null;
		});
		return key;
	};
	return {
		async seal(plain, name) {
			const sealed = await aesEncryptAsync(plain, await getKey(), { additionalData: utf8(name) });
			return sealed.combined("bytes") as Promise<Uint8Array>;
		},
		async open(sealed, name) {
			try {
				const data = AESSealedData.fromCombined(sealed);
				const plain = await aesDecryptAsync(data, await getKey(), { additionalData: utf8(name) });
				return typeof plain === "string" ? null : plain;
			} catch {
				return null;
			}
		},
		async forget() {
			key = null;
			await SecureStore.deleteItemAsync(KEY_NAME);
		},
	};
}

/** Files in the app's private documents folder (not the cache folder: the system may empty that). */
export class FileRawStore implements RawStore {
	private dir(): Directory {
		const d = new Directory(Paths.document, FOLDER);
		if (!d.exists) d.create({ intermediates: true, idempotent: true });
		return d;
	}
	async read(name: string) {
		const f = new File(this.dir(), name);
		return f.exists ? f.bytes() : null;
	}
	async write(name: string, bytes: Uint8Array) {
		const f = new File(this.dir(), name);
		await f.write(bytes);
	}
	async remove(name: string) {
		const f = new File(this.dir(), name);
		if (f.exists) f.delete();
	}
	async clear() {
		const d = new Directory(Paths.document, FOLDER);
		if (d.exists) d.delete();
	}
}

/** The kit this platform uses: sealed files on a phone, memory on the web preview. */
export function platformKit(): OfflineKit {
	if (Platform.OS === "web") return memoryKit();
	return makeOfflineKit(new SealedStore(new FileRawStore(), expoCipher()), { bytesOf: photoBytes, fromBytes: photoFromBytes }, newReplayKey);
}

/** A photo's bytes, to keep it sealed in the queue: from its blob (web) or its file (phone). */
export async function photoBytes(photo: PhotoUpload): Promise<Uint8Array> {
	if (photo.blob) return new Uint8Array(await photo.blob.arrayBuffer());
	return new File(photo.uri).bytes();
}

/**
 * A queued photo made sendable again: a blob on the web; on a phone a short-lived file in the cache
 * folder (React Native uploads a file by its address), removed by `done` once it was sent.
 */
export async function photoFromBytes(bytes: Uint8Array, name: string, type: PhotoUpload["type"]): Promise<{ photo: PhotoUpload; done: () => void }> {
	if (Platform.OS === "web") {
		const blob = new Blob([bytes as BlobPart], { type });
		return { photo: { uri: "", name, type, size: bytes.length, blob }, done: () => undefined };
	}
	const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
	const f = new File(Paths.cache, `gandalf-upload-${randomUUID()}.${ext}`);
	await f.write(bytes);
	return {
		photo: { uri: f.uri, name, type, size: bytes.length },
		done: () => {
			try {
				if (f.exists) f.delete();
			} catch {
				// The system empties its cache folder itself.
			}
		},
	};
}

/** A replay key: a random UUID (letters, digits and dashes, 36 characters). */
export function newReplayKey(): string {
	return randomUUID();
}
