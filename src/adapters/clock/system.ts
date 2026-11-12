import type { Clock } from "./port.js";

export class SystemClock implements Clock {
	now(): Date {
		return new Date();
	}
}
