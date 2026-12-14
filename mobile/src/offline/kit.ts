import type { PhotoUpload } from "../api/types";
import { ReadCache } from "./cache";
import { Connectivity } from "./net";
import { ActionQueue, type PhotoIo } from "./queue";
import { memoryStore, type SealedStore, utf8 } from "./store";

// Everything the app keeps to work in the field (lane field, D-168), made once per session: the
// sealed store, the read cache, the queue of safe actions, whether the computer answers, and how
// replay keys are made. `clear` (on unpair) removes every entry and forgets the key.

export type OfflineKit = {
	readonly store: SealedStore;
	readonly cache: ReadCache;
	readonly queue: ActionQueue;
	readonly net: Connectivity;
	readonly newKey: () => string;
	clear(): Promise<void>;
};

export function makeOfflineKit(store: SealedStore, photos: PhotoIo, newKey: () => string, now: () => Date = () => new Date()): OfflineKit {
	const cache = new ReadCache(store, now);
	const queue = new ActionQueue(store, photos, now);
	return {
		store,
		cache,
		queue,
		net: new Connectivity(now),
		newKey,
		async clear() {
			await store.clear().catch(() => undefined);
			cache.reset();
			queue.reset();
		},
	};
}

/** Photos as blobs (web preview, tests): the blob's bytes, or the address's text when there is none. */
export const blobPhotoIo: PhotoIo = {
	async bytesOf(photo: PhotoUpload) {
		return photo.blob ? new Uint8Array(await photo.blob.arrayBuffer()) : utf8(photo.uri);
	},
	async fromBytes(bytes, name, type) {
		const blob = new Blob([bytes as BlobPart], { type });
		return { photo: { uri: "", name, type, size: bytes.length, blob }, done: () => undefined };
	},
};

/** A kit in memory: the web preview and tests. */
export function memoryKit(now?: () => Date): OfflineKit {
	return makeOfflineKit(memoryStore(), blobPhotoIo, () => globalThis.crypto.randomUUID(), now);
}
