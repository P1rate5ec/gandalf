import type { LoadedPhoto } from "../api/types";
import type { SealedStore } from "./store";

// The read cache (lane field, D-168): the last answer the computer gave for the places the owner
// needs in the field (who he is and the business's time zone, Today, Inbox and its threads, Jobs and each job with its notes, checklist and time (lane jobsched), Contacts and
// each contact, Tasks, Alerts), and the job and stock photos already seen. Shown only while the
// computer can't be reached, always with "Offline, last updated …". Sealed at rest (store.ts);
// cleared on unpair.

export type Cached<T> = { data: T; saved_at: string };

/** The answers kept: one name per place, ids as the computer gives them. */
const KEPT = /^(me|today|inbox|jobs|contacts|tasks|alerts|(thread|job|job_notes|job_checklist|job_time|contact):[A-Za-z0-9_-]{1,80})$/;

/** At most this many photos are kept; the least recently seen go first. */
export const PHOTOS_KEPT = 40;
/** A single answer bigger than this is not kept (a photo is kept on its own). */
const MAX_ANSWER_BYTES = 1024 * 1024;

export const isKept = (name: string): boolean => KEPT.test(name);

export class ReadCache {
	/** The photos' order, least recent first, loaded once. */
	private photoOrder: Promise<string[]> | null = null;
	private chain: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly store: SealedStore,
		private readonly now: () => Date = () => new Date(),
	) {}

	/** Keeps an answer; a place not on the list, or too big, is not kept. */
	async save(name: string, data: unknown): Promise<void> {
		if (!isKept(name)) return;
		const entry: Cached<unknown> = { data, saved_at: this.now().toISOString() };
		if (JSON.stringify(entry).length > MAX_ANSWER_BYTES) return;
		await this.store.putJson(`read:${name}`, entry);
	}

	async load<T>(name: string): Promise<Cached<T> | null> {
		if (!isKept(name)) return null;
		const got = await this.store.getJson<Cached<T>>(`read:${name}`);
		return got && typeof got.saved_at === "string" ? got : null;
	}

	/** Keeps a photo already shown (its data URI); the oldest goes past PHOTOS_KEPT. */
	savePhoto(name: string, photo: LoadedPhoto): Promise<void> {
		return this.serial(async () => {
			const order = (await this.order()).filter((n) => n !== name);
			order.push(name);
			await this.store.putJson(`photo:${name}`, { photo, saved_at: this.now().toISOString() });
			while (order.length > PHOTOS_KEPT) {
				const old = order.shift();
				if (old !== undefined) await this.store.remove(`photo:${old}`);
			}
			this.photoOrder = Promise.resolve(order);
			await this.store.putJson("photo-order", order);
		});
	}

	async loadPhoto(name: string): Promise<LoadedPhoto | null> {
		const got = await this.store.getJson<{ photo: LoadedPhoto }>(`photo:${name}`);
		return got?.photo && typeof got.photo.uri === "string" && got.photo.uri.startsWith("data:image/") ? got.photo : null;
	}

	private order(): Promise<string[]> {
		this.photoOrder ??= this.store.getJson<string[]>("photo-order").then((o) => (Array.isArray(o) ? o.filter((x) => typeof x === "string") : []));
		return this.photoOrder;
	}

	/** Photo bookkeeping one at a time, so two photos loaded at once do not lose each other. */
	private serial(work: () => Promise<void>): Promise<void> {
		const next = this.chain.then(work, work);
		this.chain = next.catch(() => undefined);
		return next;
	}

	/** Forget the in-memory order (after the store was cleared). */
	reset(): void {
		this.photoOrder = null;
	}
}
