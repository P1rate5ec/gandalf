import { SentenceSplitter } from "../domain/safety/index.js";

const NON_WHITESPACE = /\S/;

/**
 * One-sentence lookahead over a streamed model reply (K-03). Each completed sentence is
 * held until the next piece of the reply shows what follows it: more text releases it, a
 * tool call drops it. Dropped text is only counted, never kept.
 */
export class LookaheadEmitter {
	private readonly splitter = new SentenceSplitter();
	private held: string | null = null;
	private closed = false;
	private textAfterClose = false;
	private droppedCount = 0;

	/** How many pieces of text were discarded because a tool call followed them. */
	get dropped(): number {
		return this.droppedCount;
	}

	/** Feed a text delta; returns the sentences now safe to speak. */
	text(delta: string): string[] {
		const hasText = NON_WHITESPACE.test(delta);
		if (this.closed) {
			if (hasText) this.textAfterClose = true;
			return [];
		}
		const released: string[] = [];
		if (hasText && this.held !== null) {
			released.push(this.held);
			this.held = null;
		}
		const sentences = this.splitter.push(delta);
		const last = sentences.pop();
		released.push(...sentences);
		if (last !== undefined) {
			if (this.splitter.hasPending()) released.push(last);
			else this.held = last;
		}
		return released;
	}

	/** A tool call arrived in this response: what is held or unfinished is dropped. */
	toolCall(): void {
		if (this.closed) return;
		if (this.held !== null) this.droppedCount += 1;
		this.held = null;
		if (this.splitter.flush().length > 0) this.droppedCount += 1;
		this.closed = true;
	}

	/** The response ended: on an open emitter, the held sentence and any unfinished text. */
	end(): string[] {
		if (this.closed) {
			if (this.textAfterClose) {
				this.droppedCount += 1;
				this.textAfterClose = false;
			}
			return [];
		}
		const released = this.held !== null ? [this.held] : [];
		this.held = null;
		released.push(...this.splitter.flush());
		this.closed = true;
		return released;
	}

	/** The stream failed: everything held or unfinished is discarded. */
	abort(): void {
		this.held = null;
		this.splitter.flush();
		this.closed = true;
	}
}
