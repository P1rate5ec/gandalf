import { randomBytes } from "node:crypto";
import type { VoiceAdapter } from "../../adapters/voice/port.js";
import type {
	AssistantSurface,
	EventView,
} from "../../domain/owner_agent/surface.js";

/*
 * The phone's turns and its one event stream (D-139). A turn is a `say` or a `hear`: it gets an
 * id, `status thinking` goes out at once, and the task's `task_finished` event becomes its
 * `reply`, whose speech is made once and kept for ten minutes. Approval requests go out as
 * `approval` with the signed request built from the stored row for that phone. The owner's event
 * table is read from where the phone first looked (never from the start of time).
 */

export const TURN_MS = 10 * 60_000;
const MAX_TURNS = 100;
const SPEECH_TIMEOUT_MS = 30_000;

export type PhoneEventName =
	| "status"
	| "reply"
	| "approval"
	| "file"
	| "stopped"
	| "resumed";

export interface PhoneStream {
	readonly device_id: string;
	send(event: PhoneEventName, data: object): void;
}

interface Turn {
	readonly id: string;
	readonly at: number;
	task_id: string | undefined;
	reply: string | undefined;
	speech: Promise<Uint8Array | undefined> | undefined;
}

export interface PhoneEventsOptions {
	readonly surface: AssistantSurface;
	readonly voice: VoiceAdapter | undefined;
	readonly now: () => number;
	readonly poll_ms: number;
	/** The signed request and what runs, for an open approval this phone may answer. */
	readonly approvalFor?:
		| ((approval_id: string, device_id: string) => Promise<object | undefined>)
		| undefined;
}

export class PhoneEvents {
	readonly #o: PhoneEventsOptions;
	readonly #streams = new Set<PhoneStream>();
	readonly #turns = new Map<string, Turn>();
	readonly #byTask = new Map<string, Turn>();
	#cursor: number | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;
	#busy = false;
	/** Turns whose task is not known yet: the reading must not stop under them. */
	#waiting = 0;

	constructor(options: PhoneEventsOptions) {
		this.#o = options;
	}

	get streams(): number {
		return this.#streams.size;
	}

	/** Reads from the newest event on, the first time anything needs the stream. */
	async start(): Promise<void> {
		if (this.#cursor === undefined)
			this.#cursor = await this.#o.surface.last_event_id();
		this.#timer ??= setInterval(() => void this.tick(), this.#o.poll_ms);
	}

	subscribe(stream: PhoneStream): () => void {
		this.#streams.add(stream);
		return () => {
			this.#streams.delete(stream);
			this.#idle();
		};
	}

	broadcast(event: PhoneEventName, data: object): void {
		for (const stream of this.#streams) stream.send(event, data);
	}

	/**
	 * A new turn's id. Reading starts first, so nothing the turn's task writes can come before
	 * the place reading starts from. Then exactly one of started() or abandon().
	 */
	async newTurn(): Promise<string> {
		this.#prune();
		const id = randomBytes(12).toString("base64url");
		this.#turns.set(id, {
			id,
			at: this.#o.now(),
			task_id: undefined,
			reply: undefined,
			speech: undefined,
		});
		this.#waiting++;
		try {
			await this.start();
		} catch (error) {
			this.abandon(id);
			throw error;
		}
		return id;
	}

	/** The turn's task is known: `status thinking`, and its reply is watched for. */
	started(turn_id: string, task_id: string): void {
		this.#waiting = Math.max(0, this.#waiting - 1);
		const turn = this.#turns.get(turn_id);
		if (turn === undefined) return;
		turn.task_id = task_id;
		this.#byTask.set(task_id, turn);
		this.broadcast("status", { turn_id, state: "thinking" });
	}

	/** The turn started nothing (refused, or nothing was heard). */
	abandon(turn_id: string, state?: "didnt_catch" | "idle"): void {
		this.#waiting = Math.max(0, this.#waiting - 1);
		const turn = this.#turns.get(turn_id);
		if (turn !== undefined) this.#forget(turn);
		if (state !== undefined) this.broadcast("status", { turn_id, state });
		this.#idle();
	}

	/** The turn's speech while it lives: undefined when there is none (yet, or any more). */
	speech(
		turn_id: string,
	):
		| { state: "none" }
		| { state: "ready"; audio: Promise<Uint8Array | undefined> } {
		const turn = this.#turns.get(turn_id);
		if (turn === undefined) return { state: "none" };
		if (this.#o.now() - turn.at > TURN_MS) {
			this.#forget(turn);
			return { state: "none" };
		}
		return turn.speech === undefined
			? { state: "none" }
			: { state: "ready", audio: turn.speech };
	}

	async tick(): Promise<void> {
		if (this.#busy || this.#cursor === undefined) return;
		this.#busy = true;
		try {
			const rows = await this.#o.surface.events(this.#cursor);
			for (const row of rows) {
				this.#cursor = row.id;
				await this.#take(row);
			}
		} catch {
			// The next tick tries again; the stream stays open.
		} finally {
			this.#busy = false;
			this.#idle();
		}
	}

	stop(): void {
		if (this.#timer !== undefined) clearInterval(this.#timer);
		this.#timer = undefined;
		this.#cursor = undefined;
	}

	async #take(row: EventView): Promise<void> {
		if (row.kind === "approval_requested" && row.ref_id !== null) {
			const approvalFor = this.#o.approvalFor;
			if (approvalFor === undefined) return;
			for (const stream of [...this.#streams]) {
				const request = await approvalFor(row.ref_id, stream.device_id).catch(
					() => undefined,
				);
				if (request !== undefined) stream.send("approval", request);
			}
			return;
		}
		const turn =
			row.task_id === null ? undefined : this.#byTask.get(row.task_id);
		if (turn === undefined) return;
		if (row.kind !== "task_finished") {
			this.broadcast("status", { turn_id: turn.id, state: "working" });
			return;
		}
		turn.reply = row.speak;
		turn.speech = this.#speak(row.speak);
		if (turn.task_id !== undefined) this.#byTask.delete(turn.task_id);
		this.broadcast("reply", { turn_id: turn.id, text: row.speak });
	}

	#speak(text: string): Promise<Uint8Array | undefined> {
		const voice = this.#o.voice;
		if (voice === undefined || text.trim() === "")
			return Promise.resolve(undefined);
		return voice
			.synthesize({ text, signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS) })
			.catch(() => undefined);
	}

	/** No stream and no turn waiting for its reply: stop reading. */
	#idle(): void {
		if (this.#streams.size > 0 || this.#byTask.size > 0 || this.#waiting > 0)
			return;
		this.stop();
	}

	#prune(): void {
		const now = this.#o.now();
		for (const turn of [...this.#turns.values()])
			if (now - turn.at > TURN_MS || this.#turns.size >= MAX_TURNS)
				this.#forget(turn);
	}

	#forget(turn: Turn): void {
		this.#turns.delete(turn.id);
		if (turn.task_id !== undefined && this.#byTask.get(turn.task_id) === turn)
			this.#byTask.delete(turn.task_id);
	}
}
