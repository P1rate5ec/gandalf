/**
 * K-07: one lock per call serialises its turns and its /spoken reports, first come first
 * served. A turn is refused at once (undefined, 409 turn_in_progress) while another turn holds
 * the lock or waits for it; that decision and the claim are made synchronously, so two inputs
 * racing on one call can never both run. A report is never refused: it waits behind the running
 * turn and earlier reports. BR-1: once the running turn was cut (`yieldTurn`), one next turn waits
 * for it to finish its clean-up instead of being refused.
 */

type Kind = "turn" | "report";

interface Waiter {
	kind: Kind;
	grant: (release: () => void) => void;
}

export class CallLock {
	private held: Kind | undefined;
	/** The running turn was cut and is only finishing: the next turn may wait for it. */
	private yielding = false;
	private readonly waiting: Waiter[] = [];

	get busy(): boolean {
		return this.held !== undefined;
	}

	acquireTurn(): Promise<(() => void) | undefined> {
		if (
			(this.held === "turn" && !this.yielding) ||
			this.waiting.some((w) => w.kind === "turn")
		)
			return Promise.resolve(undefined);
		return this.claim("turn");
	}

	/** The running turn was cut by the transport: the next turn may queue behind it. */
	yieldTurn(): void {
		if (this.held === "turn") this.yielding = true;
	}

	acquireReport(): Promise<() => void> {
		return this.claim("report");
	}

	private claim(kind: Kind): Promise<() => void> {
		if (this.held === undefined && this.waiting.length === 0) {
			this.held = kind;
			return Promise.resolve(this.releaser());
		}
		return new Promise((grant) => {
			this.waiting.push({ kind, grant });
		});
	}

	/** Hands the lock to the next waiter, or frees it. Calling it again does nothing. */
	private releaser(): () => void {
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.yielding = false;
			const next = this.waiting.shift();
			if (next === undefined) {
				this.held = undefined;
				return;
			}
			this.held = next.kind;
			next.grant(this.releaser());
		};
	}
}
