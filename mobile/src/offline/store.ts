// The phone's offline store (lane field, D-168): what the app keeps on the phone to work without
// the computer, encrypted at rest. Every entry is sealed with AES-256-GCM under a key that lives
// only in the platform's secure storage (Keychain / Keystore, this device only), and is bound to
// its own name (additional data), so an entry copied under another name does not open. An entry
// that does not open is treated as missing and removed (fail closed). The device token is never
// written here: it stays in secure storage (src/session/storage.ts) and no cached answer holds it.
// Unpairing clears every entry and forgets the key.

/** Where the sealed bytes are kept: files on a phone, memory on the web preview and in tests. */
export interface RawStore {
	read(name: string): Promise<Uint8Array | null>;
	write(name: string, bytes: Uint8Array): Promise<void>;
	remove(name: string): Promise<void>;
	/** Removes every entry. */
	clear(): Promise<void>;
}

/** AES-GCM with the entry's name as additional data. */
export interface Cipher {
	seal(plain: Uint8Array, name: string): Promise<Uint8Array>;
	/** Null when the bytes do not open under this key and this name. */
	open(sealed: Uint8Array, name: string): Promise<Uint8Array | null>;
	/** Forgets the key: nothing sealed before can be opened again. */
	forget(): Promise<void>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const utf8 = (text: string): Uint8Array => encoder.encode(text);

/** A file name for an entry name: its UTF-8 bytes in hex, so no name can reach outside the folder. */
export function fileNameOf(name: string): string {
	let out = "";
	for (const b of utf8(name)) out += b.toString(16).padStart(2, "0");
	return out;
}

export class MemoryRawStore implements RawStore {
	readonly files = new Map<string, Uint8Array>();
	async read(name: string) {
		return this.files.get(name) ?? null;
	}
	async write(name: string, bytes: Uint8Array) {
		this.files.set(name, bytes);
	}
	async remove(name: string) {
		this.files.delete(name);
	}
	async clear() {
		this.files.clear();
	}
}

/** Entries sealed before they reach the raw store, opened after. */
export class SealedStore {
	constructor(
		private readonly raw: RawStore,
		private readonly cipher: Cipher,
	) {}

	async putBytes(name: string, bytes: Uint8Array): Promise<void> {
		await this.raw.write(fileNameOf(name), await this.cipher.seal(bytes, name));
	}

	async getBytes(name: string): Promise<Uint8Array | null> {
		const file = fileNameOf(name);
		let sealed: Uint8Array | null;
		try {
			sealed = await this.raw.read(file);
		} catch {
			return null;
		}
		if (sealed === null) return null;
		const plain = await this.cipher.open(sealed, name).catch(() => null);
		if (plain === null) await this.raw.remove(file).catch(() => undefined);
		return plain;
	}

	async putJson(name: string, value: unknown): Promise<void> {
		await this.putBytes(name, utf8(JSON.stringify(value)));
	}

	async getJson<T>(name: string): Promise<T | null> {
		const bytes = await this.getBytes(name);
		if (bytes === null) return null;
		try {
			return JSON.parse(decoder.decode(bytes)) as T;
		} catch {
			await this.remove(name);
			return null;
		}
	}

	async remove(name: string): Promise<void> {
		await this.raw.remove(fileNameOf(name));
	}

	/**
	 * Every entry gone, and the key forgotten. The key is forgotten even when removing the files
	 * fails (FL-334): whatever is left can then never be opened, and is dropped when read.
	 */
	async clear(): Promise<void> {
		try {
			await this.raw.clear();
		} finally {
			await this.cipher.forget();
		}
	}
}

/**
 * AES-256-GCM through WebCrypto, with a key held in memory only (the web preview, and tests). A
 * new key after `forget`. The nonce is 12 random bytes, kept in front of the sealed bytes.
 */
export function webCryptoCipher(subtle: SubtleCrypto = globalThis.crypto.subtle): Cipher {
	let key: Promise<CryptoKey> | null = null;
	const getKey = () => {
		key ??= subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]) as Promise<CryptoKey>;
		return key;
	};
	return {
		async seal(plain, name) {
			const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
			const out = new Uint8Array(
				await subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(name) as BufferSource }, await getKey(), plain as BufferSource),
			);
			const joined = new Uint8Array(iv.length + out.length);
			joined.set(iv);
			joined.set(out, iv.length);
			return joined;
		},
		async open(sealed, name) {
			if (sealed.length < 12 + 16) return null;
			try {
				const plain = await subtle.decrypt(
					{ name: "AES-GCM", iv: sealed.slice(0, 12) as BufferSource, additionalData: utf8(name) as BufferSource },
					await getKey(),
					sealed.slice(12) as BufferSource,
				);
				return new Uint8Array(plain);
			} catch {
				return null;
			}
		},
		async forget() {
			key = null;
		},
	};
}

/** A store in memory, sealed with a memory key: the web preview and tests. */
export function memoryStore(): SealedStore {
	return new SealedStore(new MemoryRawStore(), webCryptoCipher());
}
