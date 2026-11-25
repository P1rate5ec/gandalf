import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PhotoExtension, PhotoStore } from "./port.js";

const NAME = /^[a-f0-9]{48}\.(?:jpg|png|webp)$/;

/** Photos in one private folder (0700, files 0600); no name that came from a visitor is used. */
export class FilePhotoStore implements PhotoStore {
	constructor(private readonly dir: string) {}

	async put(data: Buffer, extension: PhotoExtension): Promise<string> {
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		const name = `${randomBytes(24).toString("hex")}.${extension}`;
		const file = await open(join(this.dir, name), "wx", 0o600);
		try {
			await file.writeFile(data);
			await file.sync();
		} finally {
			await file.close();
		}
		return name;
	}

	async get(name: string): Promise<Buffer | null> {
		if (!NAME.test(name)) return null;
		try {
			const file = await open(
				join(this.dir, name),
				constants.O_RDONLY | constants.O_NOFOLLOW,
			);
			try {
				return await file.readFile();
			} finally {
				await file.close();
			}
		} catch {
			return null;
		}
	}

	async remove(name: string): Promise<void> {
		if (NAME.test(name)) await rm(join(this.dir, name), { force: true });
	}

	async list(): Promise<{ name: string; modified_ms: number }[]> {
		let names: string[];
		try {
			names = await readdir(this.dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}
		const out: { name: string; modified_ms: number }[] = [];
		for (const name of names.filter((n) => NAME.test(n))) {
			const stat = await lstat(join(this.dir, name));
			out.push({ name, modified_ms: stat.mtimeMs });
		}
		return out;
	}
}
