import { isApiError } from "../api/client";
import type { NoteSource } from "../api/field";
import type { GandalfApi, JobPhotoStage, PhotoUpload, WrittenChannel } from "../api/types";
import type { SealedStore } from "./store";

// The queue of safe actions (lane field, D-168). While the computer can't be reached, the owner may
// still add a job note or photo, close a task that is not urgent, take stock in, write a draft (it
// waits for his approval on the computer like any draft), or mark an alert seen. Each is kept here,
// sealed, with its replay key, and sent in order when the computer answers again. The computer does
// each at most once per key (contract section "field").
//
// Never queued: money, approvals, an urgent task, anything behind Face ID. Those need a live check
// of the exact bytes the owner saw, and Face ID at that moment. `queueable` refuses them.
//
// Replay stops at the first action the computer refuses (for example 409 "changed": the task changed
// since it was shown) and asks the owner: try it again, or remove it. Nothing after it is sent
// until he decides, so the order he did things in is kept.

export type SafeAction =
	| { kind: "job_note"; job_id: string; job_title: string; text: string; source: NoteSource }
	| { kind: "job_photo"; job_id: string; job_title: string; stage: JobPhotoStage; caption: string; photo: PhotoUpload }
	| { kind: "task_close"; task_id: string; title: string; updated_at: string; urgent: boolean }
	| { kind: "stock_intake"; words: string; photo: PhotoUpload }
	| { kind: "draft"; contact_id: string; name: string; channel: WrittenChannel; body: string }
	| { kind: "alert_ack"; alert_id: string }
	// Lane jobsched (D-185, D-186): a checklist line added or ticked, clock in, clock out. `at` is
	// when the owner did it, sent live and from the queue alike (the same bytes, so a replay matches).
	| { kind: "checklist_add"; job_id: string; job_title: string; label: string }
	| { kind: "checklist_tick"; job_id: string; job_title: string; item_id: string; label: string; done: boolean; at: string }
	| { kind: "clock_in"; job_id: string; job_title: string; at: string }
	| { kind: "clock_out"; job_id: string; job_title: string; at: string };

export type ActionKind = SafeAction["kind"];

/** What is kept for one queued action (the photo's bytes are kept on their own). */
export type KeptPhoto = { name: string; type: PhotoUpload["type"]; size: number };

/** An action as kept: its photo, if any, by name, type and size only (distributes over the kinds). */
type Kept<A> = A extends { photo: PhotoUpload } ? Omit<A, "photo"> & { photo: KeptPhoto } : A;

export type QueuedAction = Kept<SafeAction> & {
	key: string;
	queued_at: string;
	/** `waiting` is sent on the next try; `stopped` waits for the owner (see `problem`). */
	state: "waiting" | "stopped";
	problem?: string;
	code?: string;
};

/** Whether an action may wait in the queue: only the safe kinds, and never an urgent task. */
export function queueable(action: SafeAction): boolean {
	if (action.kind === "task_close") return !action.urgent;
	return ["job_note", "job_photo", "stock_intake", "draft", "alert_ack", "checklist_add", "checklist_tick", "clock_in", "clock_out"].includes(action.kind);
}

/** A short plain line for the owner: what is waiting. */
export function labelOf(a: SafeAction | QueuedAction): string {
	switch (a.kind) {
		case "job_note":
			return `Note on ${a.job_title}: “${a.text.length > 60 ? `${a.text.slice(0, 57)}…` : a.text}”`;
		case "job_photo":
			return `Photo for ${a.job_title}${a.caption.trim() ? `: ${a.caption.trim()}` : ""}`;
		case "task_close":
			return `Close task: ${a.title}`;
		case "stock_intake":
			return `New stock: ${a.words.trim() || "photo only"}`;
		case "draft":
			return `Draft ${a.channel === "sms" ? "text" : "email"} to ${a.name} (waits for your approval)`;
		case "alert_ack":
			return "Mark an alert as seen";
		case "checklist_add":
			return `Checklist on ${a.job_title}: add “${a.label.length > 60 ? `${a.label.slice(0, 57)}…` : a.label}”`;
		case "checklist_tick":
			return `Checklist on ${a.job_title}: ${a.done ? "done" : "not done"}: “${a.label.length > 60 ? `${a.label.slice(0, 57)}…` : a.label}”`;
		case "clock_in":
			return `Clock in on ${a.job_title}`;
		case "clock_out":
			return `Clock out of ${a.job_title}`;
	}
}

/** Sends one action, live or from the queue, with its replay key. */
export async function sendAction(api: GandalfApi, a: SafeAction, key: string): Promise<unknown> {
	const opts = { key };
	switch (a.kind) {
		case "job_note":
			return api.addJobNote(a.job_id, a.text, a.source, opts);
		case "job_photo":
			return api.addJobPhoto(a.job_id, a.photo, a.stage, a.caption, opts);
		case "task_close":
			return api.closeTask(a.task_id, { updated_at: a.updated_at }, opts);
		case "stock_intake":
			return api.stockIntake(a.photo, a.words, opts);
		case "draft":
			return api.draftMessage(a.contact_id, a.channel, a.body, opts);
		case "alert_ack":
			return api.ackAlert(a.alert_id, opts);
		case "checklist_add":
			return api.addChecklistItem(a.job_id, a.label, opts);
		case "checklist_tick":
			return api.tickChecklistItem(a.job_id, a.item_id, a.done, a.at, opts);
		case "clock_in":
			return api.clockIn(a.job_id, a.at, opts);
		case "clock_out":
			return api.clockOut(a.job_id, a.at, opts);
	}
}

/** How photos are kept and made sendable again (native.ts on a phone; plain blobs in tests). */
export type PhotoIo = {
	bytesOf(photo: PhotoUpload): Promise<Uint8Array>;
	fromBytes(bytes: Uint8Array, name: string, type: PhotoUpload["type"]): Promise<{ photo: PhotoUpload; done: () => void }>;
};

export type ReplayOutcome =
	| { readonly kind: "done"; readonly sent: number }
	| { readonly kind: "offline"; readonly sent: number }
	| { readonly kind: "stopped"; readonly sent: number; readonly at: QueuedAction };

/** At most this many actions wait; past it the owner is asked to connect first. */
export const QUEUE_MAX = 100;

export class QueueFull extends Error {
	constructor() {
		super("Too many changes are waiting. Connect to your computer to send them first.");
		this.name = "QueueFull";
	}
}

/** The computer refused it: a plain sentence for the owner, from the computer's own words. */
const STOPPED_WORDS: Record<string, string> = {
	changed: "It changed on the computer since you saw it, so nothing was done. Look at it again, then remove this or try again.",
	not_open: "It is already closed on the computer.",
	unsure: "The computer stopped while saving this and can't tell whether it was saved. Look first; remove this if it's there.",
	key_reused: "The computer already used this change's key for something else. Nothing was done. Remove this and do it again.",
	not_found: "It is no longer on the computer. Remove this.",
};

export class ActionQueue {
	private list: Promise<QueuedAction[]> | null = null;
	private running: Promise<ReplayOutcome> | null = null;
	private readonly listeners = new Set<() => void>();
	private snapshot: QueuedAction[] = [];

	constructor(
		private readonly store: SealedStore,
		private readonly photos: PhotoIo,
		private readonly now: () => Date = () => new Date(),
	) {}

	/** What waits, in order (as last loaded). */
	get items(): readonly QueuedAction[] {
		return this.snapshot;
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	async load(): Promise<QueuedAction[]> {
		this.list ??= this.store.getJson<QueuedAction[]>("queue").then((q) => {
			const ok = Array.isArray(q) ? q.filter((x) => x && typeof x.key === "string" && typeof x.kind === "string") : [];
			this.snapshot = ok;
			this.emit();
			return ok;
		});
		return this.list;
	}

	/** Keeps an action to send later, under the key it was (perhaps) already sent with. */
	add(action: SafeAction, key: string): Promise<QueuedAction> {
		if (!queueable(action)) return Promise.reject(new Error("queue: this action is never queued"));
		return this.serial(() => this.addNow(action, key));
	}

	private async addNow(action: SafeAction, key: string): Promise<QueuedAction> {
		const list = await this.load();
		if (list.length >= QUEUE_MAX) throw new QueueFull();
		let item: QueuedAction;
		if ("photo" in action) {
			const bytes = await this.photos.bytesOf(action.photo);
			await this.store.putBytes(`queue-photo:${key}`, bytes);
			item = {
				...action,
				photo: { name: action.photo.name, type: action.photo.type, size: bytes.length },
				key,
				queued_at: this.now().toISOString(),
				state: "waiting",
			} as QueuedAction;
		} else {
			item = { ...action, key, queued_at: this.now().toISOString(), state: "waiting" } as QueuedAction;
		}
		await this.save([...list, item]);
		return item;
	}

	/** The owner removes one (for example after a refusal). Its photo goes with it. */
	remove(key: string): Promise<void> {
		return this.serial(async () => {
			const list = await this.load();
			await this.store.remove(`queue-photo:${key}`);
			await this.save(list.filter((x) => x.key !== key));
		});
	}

	/** The owner asks to send a stopped one again (same key: never done twice). */
	retry(key: string): Promise<void> {
		return this.serial(async () => {
			const list = await this.load();
			await this.save(
				list.map((x) => {
					if (x.key !== key) return x;
					const { problem: _p, code: _c, ...rest } = x;
					return { ...rest, state: "waiting" as const } as QueuedAction;
				}),
			);
		});
	}

	/** Sends what waits, in order, one at a time; one replay at a time. */
	replay(api: GandalfApi): Promise<ReplayOutcome> {
		this.running ??= this.replayNow(api).finally(() => {
			this.running = null;
		});
		return this.running;
	}

	/** Forgets everything (unpair). The store itself is cleared by its owner. */
	reset(): void {
		this.list = null;
		this.snapshot = [];
		this.emit();
	}

	private async replayNow(api: GandalfApi): Promise<ReplayOutcome> {
		let sent = 0;
		for (;;) {
			const list = await this.load();
			const next = list[0];
			if (next === undefined) return { kind: "done", sent };
			if (next.state === "stopped") return { kind: "stopped", sent, at: next };
			const action = await this.actionOf(next);
			if (action === null) {
				await this.stop(next, "photo_missing", "The photo kept for this could not be read on the phone. Remove this and add the photo again.");
				return { kind: "stopped", sent, at: next };
			}
			try {
				await sendAction(api, action.action, next.key);
			} catch (e) {
				if (isApiError(e) && (e.kind === "offline" || e.kind === "unpaired" || e.code === "in_progress" || e.code === "rate_limited")) {
					return { kind: "offline", sent };
				}
				const code = isApiError(e) ? e.code : "failed";
				const words = STOPPED_WORDS[code] ?? (isApiError(e) && e.message ? e.message : "The computer did not take this. Try again, or remove it.");
				const stopped = await this.stop(next, code, words);
				return { kind: "stopped", sent, at: stopped };
			} finally {
				action.done();
			}
			sent += 1;
			await this.remove(next.key);
		}
	}

	private async actionOf(item: QueuedAction): Promise<{ action: SafeAction; done: () => void } | null> {
		const { key: _k, queued_at: _q, state: _s, problem: _p, code: _c, ...rest } = item;
		if (!("photo" in rest)) return { action: rest as SafeAction, done: () => undefined };
		const bytes = await this.store.getBytes(`queue-photo:${item.key}`);
		if (bytes === null) return null;
		const made = await this.photos.fromBytes(bytes, rest.photo.name, rest.photo.type);
		return { action: { ...rest, photo: made.photo } as SafeAction, done: made.done };
	}

	private stop(item: QueuedAction, code: string, problem: string): Promise<QueuedAction> {
		return this.serial(async () => {
			const list = await this.load();
			const stopped: QueuedAction = { ...item, state: "stopped", code, problem };
			await this.save(list.map((x) => (x.key === item.key ? stopped : x)));
			return stopped;
		});
	}

	private chain: Promise<unknown> = Promise.resolve();

	/** Changes to the list one at a time, so an action added during a replay is never lost. */
	private serial<T>(work: () => Promise<T>): Promise<T> {
		const next = this.chain.then(work, work);
		this.chain = next.catch(() => undefined);
		return next;
	}

	private async save(list: QueuedAction[]): Promise<void> {
		await this.store.putJson("queue", list);
		this.list = Promise.resolve(list);
		this.snapshot = list;
		this.emit();
	}

	private emit() {
		for (const l of [...this.listeners]) l();
	}
}
