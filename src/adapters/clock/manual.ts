import type { Clock } from "./port.js";

/** Test clock: time moves only when told to. */
export class ManualClock implements Clock {
	private current: number;

	constructor(start: Date) {
		this.current = start.getTime();
	}

	now(): Date {
		return new Date(this.current);
	}

	set(date: Date): void {
		this.current = date.getTime();
	}

	advance(ms: number): void {
		this.current += ms;
	}
}
