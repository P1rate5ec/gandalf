import type { PhotoType } from "../../domain/resale/images.js";

/** Where stock photos live: on this machine, under names that code made. */
export interface PhotoStore {
	/** Keeps the bytes; returns the random name. */
	put(bytes: Uint8Array, type: PhotoType): Promise<string>;
	/** Undefined for anything that is not a stored name or is not there. */
	read(stored_name: string): Promise<Uint8Array | undefined>;
	remove(stored_name: string): Promise<void>;
	/** The names of files the owner put in the inbox folder. */
	listInbox(): Promise<string[]>;
	readInbox(name: string): Promise<Uint8Array | undefined>;
	removeInbox(name: string): Promise<void>;
	/** Writes the listing and copies of its photos to a new folder; returns the folder's name. */
	exportListing(text: string, stored_names: readonly string[]): Promise<string>;
}
