/** Where job photos are kept. A name is one the service made up; nothing else is accepted. */
export interface PhotoStore {
	put(name: string, bytes: Uint8Array): Promise<void>;
	/** undefined: there is no such file. */
	read(name: string): Promise<Uint8Array | undefined>;
	/** True once there is no such file any more. */
	remove(name: string): Promise<boolean>;
}

export const PHOTO_NAME = /^[0-9a-f]{32}\.(jpg|png|webp)$/;
