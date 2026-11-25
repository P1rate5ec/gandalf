import { randomBytes } from "node:crypto";
import { constants, mkdirSync, realpathSync } from "node:fs";
import {
	copyFile,
	mkdir,
	open,
	readdir,
	rm,
	unlink,
	writeFile,
} from "node:fs/promises";
import { extname, join } from "node:path";
import {
	MAX_PHOTO_BYTES,
	PHOTO_EXTENSION,
	type PhotoType,
	STORED_PHOTO_NAME,
} from "../../domain/resale/images.js";
import type { PhotoStore } from "./port.js";

/**
 * Three folders under one root (RESALE_DIR, var/resale by default): `photos` (random names),
 * `inbox` (where the owner drops files) and `exports`. A file is opened without following a
 * link and must be a plain, singly linked file within the size limit.
 */

const INBOX_NAME = /^(?!\.)[^/\\\p{C}]{1,120}$/u;

async function readPlainFile(path: string): Promise<Uint8Array | undefined> {
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	try {
		// Non-blocking: a pipe put in the folder must not hang the reader.
		handle = await open(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		const stat = await handle.stat();
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_PHOTO_BYTES)
			return undefined;
		return await handle.readFile();
	} catch {
		return undefined;
	} finally {
		await handle?.close();
	}
}

export class FsPhotoStore implements PhotoStore {
	readonly #photos: string;
	readonly #inbox: string;
	readonly #exports: string;

	constructor(root: string) {
		mkdirSync(root, { recursive: true, mode: 0o700 });
		const real = realpathSync(root);
		this.#photos = join(real, "photos");
		this.#inbox = join(real, "inbox");
		this.#exports = join(real, "exports");
		for (const folder of [this.#photos, this.#inbox, this.#exports])
			mkdirSync(folder, { recursive: true, mode: 0o700 });
	}

	async put(bytes: Uint8Array, type: PhotoType): Promise<string> {
		const name = `${randomBytes(16).toString("hex")}.${PHOTO_EXTENSION[type]}`;
		await writeFile(join(this.#photos, name), bytes, {
			flag: "wx",
			mode: 0o600,
		});
		return name;
	}

	async read(stored_name: string): Promise<Uint8Array | undefined> {
		return STORED_PHOTO_NAME.test(stored_name)
			? readPlainFile(join(this.#photos, stored_name))
			: undefined;
	}

	async remove(stored_name: string): Promise<void> {
		if (STORED_PHOTO_NAME.test(stored_name))
			await rm(join(this.#photos, stored_name), { force: true });
	}

	async listInbox(): Promise<string[]> {
		const entries = await readdir(this.#inbox, { withFileTypes: true });
		const names: string[] = [];
		for (const entry of entries) {
			if (!entry.isFile() || !INBOX_NAME.test(entry.name)) continue;
			const handle = await open(
				join(this.#inbox, entry.name),
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			).catch(() => undefined);
			if (handle === undefined) continue;
			const stat = await handle.stat();
			await handle.close();
			if (stat.isFile() && stat.nlink === 1) names.push(entry.name);
		}
		return names.sort().slice(0, 100);
	}

	async readInbox(name: string): Promise<Uint8Array | undefined> {
		return INBOX_NAME.test(name)
			? readPlainFile(join(this.#inbox, name))
			: undefined;
	}

	async removeInbox(name: string): Promise<void> {
		if (INBOX_NAME.test(name))
			await unlink(join(this.#inbox, name)).catch(() => undefined);
	}

	async exportListing(
		text: string,
		stored_names: readonly string[],
	): Promise<string> {
		const folder = randomBytes(16).toString("hex");
		const path = join(this.#exports, folder);
		await mkdir(path, { mode: 0o700 });
		await writeFile(join(path, "listing.txt"), `${text}\n`, { mode: 0o600 });
		let n = 0;
		for (const name of stored_names) {
			if (!STORED_PHOTO_NAME.test(name)) continue;
			n += 1;
			await copyFile(
				join(this.#photos, name),
				join(path, `photo-${n}${extname(name)}`),
				constants.COPYFILE_EXCL,
			);
		}
		return folder;
	}
}
