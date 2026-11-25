/** The time a call runs on; a test moves it by hand. */
export interface RelayTimer {
	set(ms: number, run: () => void): unknown;
	clear(handle: unknown): void;
	now(): number;
}

const MAX_KEYS = 32;
const KEY_GAP_MS = 1_200;
const COLLECT_GAP_MS = 4_000;

/**
 * Keypad digits arrive one by one; the brain takes them together: at `#`, at the length it asked
 * for, or after a pause (a longer one while it is collecting).
 */
export class Keypad {
	/** How many digits the brain asked for; null when it asked for none. */
	collecting: number | null = null;
	private keys = "";
	private pause: unknown;

	constructor(
		private readonly timer: RelayTimer,
		private readonly entered: (digits: string) => void,
	) {}

	press(digit: string): void {
		this.keys += digit;
		this.timer.clear(this.pause);
		const full =
			digit === "#" ||
			this.keys.length >= Math.min(this.collecting ?? MAX_KEYS, MAX_KEYS);
		if (full) this.flush();
		else
			this.pause = this.timer.set(
				this.collecting === null ? KEY_GAP_MS : COLLECT_GAP_MS,
				() => this.flush(),
			);
	}

	flush(): void {
		const digits = this.keys;
		this.clear();
		if (digits !== "") this.entered(digits);
	}

	clear(): void {
		this.timer.clear(this.pause);
		this.keys = "";
	}
}
