import { constants } from "node:fs";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PHOTO_NAME, type PhotoStore } from "./port.js";

/*
 * Photos in one folder of this computer, readable by its owner only. A name is checked
 * before it touches the disk, a link is never followed, and nothing is ever overwritten.
 */

export const DEFAULT_PHOTO_DIR = "var/job_photos";
const MAX_READ = 16 * 1024 * 1024;

const missing = (error: unknown) =>
	(error as NodeJS.ErrnoException | null)?.code === "ENOENT";

export class FolderPhotoStore implements PhotoStore {
	private readonly dir: string;

	constructor(dir: string) {
		this.dir = resolve(dir);
	}

	private path(name: string): string {
		if (!PHOTO_NAME.test(name)) throw new Error("not a photo's name");
		return join(this.dir, name);
	}

	/** The folder itself must be a folder: a link put in its place is refused. */
	private async folder(): Promise<void> {
		if (!(await lstat(this.dir)).isDirectory())
			throw new Error("the photo folder is not a folder");
	}

	async put(name: string, bytes: Uint8Array): Promise<void> {
		const path = this.path(name);
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		await this.folder();
		const file = await open(path, "wx", 0o600);
		try {
			await file.writeFile(bytes);
			await file.sync();
		} finally {
			await file.close();
		}
	}

	async read(name: string): Promise<Uint8Array | undefined> {
		const path = this.path(name);
		let file: Awaited<ReturnType<typeof open>>;
		try {
			await this.folder();
			file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
		} catch (error) {
			if (missing(error)) return undefined;
			throw error;
		}
		try {
			const info = await file.stat();
			if (!info.isFile() || info.size > MAX_READ)
				throw new Error("not a photo file");
			return new Uint8Array(await file.readFile());
		} finally {
			await file.close();
		}
	}

	async remove(name: string): Promise<boolean> {
		const path = this.path(name);
		try {
			await this.folder();
			await unlink(path);
		} catch (error) {
			if (!missing(error)) throw error;
		}
		return true;
	}
}
