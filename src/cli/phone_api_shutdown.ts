/**
 * `pnpm phone:api`'s graceful shutdown (D-159, lane prodready). On SIGTERM or SIGINT: stop taking
 * requests and let those in flight finish (Fastify's close; a request that arrives meanwhile gets
 * 503), then end the assistant, then close the database, each once and in order. A step that fails
 * is named by its step and error class, never its message, and the others still run. Past the
 * deadline, or on a second signal, the process ends at once with code 1, so a stuck request never
 * keeps the old server holding the port.
 */

export interface ShutdownStep {
	readonly name: string;
	readonly run: () => Promise<void>;
}

export interface SignalSource {
	on(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown;
}

export interface ShutdownOptions {
	readonly signals: SignalSource;
	readonly steps: readonly ShutdownStep[];
	readonly timeout_ms: number;
	readonly exit: (code: number) => void;
	readonly stderr: (text: string) => void;
}

export const SHUTDOWN_TIMEOUT_MS = 15_000;

const classOf = (error: unknown): string =>
	error instanceof Error && /^[A-Za-z0-9_]{1,64}$/.test(error.constructor.name)
		? error.constructor.name
		: "unknown";

export function stopOnSignals(options: ShutdownOptions): void {
	let stopping = false;
	let ended = false;
	let deadline: ReturnType<typeof setTimeout> | undefined;
	const end = (code: number) => {
		if (ended) return;
		ended = true;
		if (deadline !== undefined) clearTimeout(deadline);
		options.exit(code);
	};
	const onSignal = () => {
		if (stopping) {
			options.stderr("phone API: second signal, stopping now\n");
			end(1);
			return;
		}
		stopping = true;
		options.stderr("phone API: stopping (finishing requests in flight)\n");
		deadline = setTimeout(() => {
			options.stderr(
				`phone API: did not stop within ${Math.round(options.timeout_ms / 1000)} s, stopping now\n`,
			);
			end(1);
		}, options.timeout_ms);
		deadline.unref?.();
		void (async () => {
			let failed = false;
			for (const step of options.steps) {
				try {
					await step.run();
				} catch (error) {
					failed = true;
					options.stderr(
						`phone API: ${step.name} did not stop cleanly (${classOf(error)})\n`,
					);
				}
			}
			end(failed ? 1 : 0);
		})();
	};
	// The first signal of either kind starts the shutdown; the next one forces it.
	for (const signal of ["SIGTERM", "SIGINT"] as const)
		options.signals.on(signal, onSignal);
}
