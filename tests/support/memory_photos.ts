import type { PhotoStore } from "../../src/adapters/photo_store/port.js";

export class MemoryPhotos implements PhotoStore {
	files = new Map<string, Buffer>();
	failing = false;
	private n = 0;
	async put(data: Buffer, ext: string) {
		if (this.failing) throw new Error("disk full");
		const name = `${(++this.n).toString(16).padStart(48, "0")}.${ext}`;
		this.files.set(name, data);
		return name;
	}
	async get(name: string) {
		return this.files.get(name) ?? null;
	}
	async remove(name: string) {
		this.files.delete(name);
	}
	async list() {
		return [...this.files.keys()].map((name) => ({ name, modified_ms: 0 }));
	}
}
