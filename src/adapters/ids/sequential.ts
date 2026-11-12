import type { IdGenerator } from "./port.js";

/** Deterministic valid v4-shaped UUIDs: 00000000-0000-4000-8000-000000000001, ...002, ... */
export class SequentialIdGenerator implements IdGenerator {
	private counter: number;

	/** @param after the last value already used (default 0, so the first id ends in 1) */
	constructor(after = 0) {
		this.counter = after;
	}

	uuid(): string {
		this.counter += 1;
		return `00000000-0000-4000-8000-${this.counter.toString(16).padStart(12, "0")}`;
	}
}
