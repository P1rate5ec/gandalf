export type PhotoExtension = "jpg" | "png" | "webp";

/** Where a lead's photos are kept: outside the database and outside any web root. */
export interface PhotoStore {
	/** Keeps the bytes under a new random name and returns it. */
	put(data: Buffer, extension: PhotoExtension): Promise<string>;
	/** Null when there is no such photo, or the name is not one this store made. */
	get(name: string): Promise<Buffer | null>;
	remove(name: string): Promise<void>;
	list(): Promise<{ name: string; modified_ms: number }[]>;
}
