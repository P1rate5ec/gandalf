// Whether the computer answers (lane field, D-168), as the app's own calls find it: an answer of any
// kind means reachable, a call that could not reach it means not. No extra polling: the events poll
// (every 5 s while the app is open) keeps it current.

export type NetState = { reachable: boolean | null; changed_at: string | null };

export class Connectivity {
	private state: NetState = { reachable: null, changed_at: null };
	private readonly listeners = new Set<() => void>();

	constructor(private readonly now: () => Date = () => new Date()) {}

	get current(): NetState {
		return this.state;
	}

	reached(): void {
		this.set(true);
	}

	lost(): void {
		this.set(false);
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	private set(reachable: boolean) {
		if (this.state.reachable === reachable) return;
		this.state = { reachable, changed_at: this.now().toISOString() };
		for (const l of [...this.listeners]) l();
	}
}
