/** A wait that a signal can end: `stop()` ends the wait under way and every later one. */
export function stoppableWait(): {
	/** false: stopped. */
	wait(ms: number): Promise<boolean>;
	stopped(): boolean;
	stop(): void;
} {
	let stopped = false;
	let wake: (() => void) | undefined;
	return {
		wait: (ms) => {
			if (stopped) return Promise.resolve(false);
			return new Promise<boolean>((done) => {
				const timer = setTimeout(end, ms);
				function end() {
					clearTimeout(timer);
					wake = undefined;
					done(!stopped);
				}
				wake = end;
			});
		},
		stopped: () => stopped,
		stop: () => {
			stopped = true;
			wake?.();
		},
	};
}
