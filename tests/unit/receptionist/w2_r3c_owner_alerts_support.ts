// D-030 round 3 (re-review of round 2, item 4 and CR2-3): the seam the tests use to wait for
// owner alerts, now that `end()` no longer waits for them.
//
// The seam (to be built; it does not exist before this round):
//
//   src/receptionist/owner_alerts.ts
//     export function createOwnerAlerts(options?: OwnerAlertsOptions): OwnerAlerts
//
//   OwnerAlerts, one per process (the brain app's), owns every owner alert in flight:
//     drain(): Promise<void>  resolves once every alert started before the call has settled
//                             (written, skipped or failed); never rejects; arms no timer.
//     close(): Promise<void>  at app close: no new alert starts after it; waits for the alerts
//                             in flight up to `close_bound_ms`, through `wait`, and then
//                             abandons the rest, which issue no further statement (nothing is
//                             left to fire against a closed database); never rejects.
//     in_flight: number       alerts started and not yet settled.
//
//   Reached from:
//     CallSessionDeps.owner_alerts   a session starts its alerts through it;
//     BrainAppDeps.owner_alerts      the brain app passes it to every session, and its close
//                                    (after ending the live calls) awaits owner_alerts.close().
//
// Until it exists, the loader below finds nothing: tests that need it fail on that, with this
// file's path in the message, and the frozen tests that only wait for alerts fall back to
// today's behaviour (`end()` waits for the alert), so they keep passing.
import type { SessionLogger } from "../../../src/receptionist/types.js";

export const OWNER_ALERTS_MODULE = "src/receptionist/owner_alerts.ts";

export interface OwnerAlerts {
	drain(): Promise<void>;
	close(): Promise<void>;
	readonly in_flight: number;
}

export interface OwnerAlertsOptions {
	/** How long close() waits for alerts in flight before it abandons them. */
	readonly close_bound_ms?: number;
	/** The wait close() uses for that bound; default a real, unref'd timer. Tests inject a gate. */
	readonly wait?: (ms: number) => Promise<void>;
	/** Where an alert that could not be written is logged (event and error class only). */
	readonly logger?: SessionLogger;
}

export interface OwnerAlertsModule {
	createOwnerAlerts(options?: OwnerAlertsOptions): OwnerAlerts;
}

let loading: Promise<OwnerAlertsModule | undefined> | undefined;

/** The seam's module, or undefined while it does not exist. */
export function loadOwnerAlerts(): Promise<OwnerAlertsModule | undefined> {
	// A computed specifier: typecheck passes before the module exists.
	const specifier = [
		"..",
		"..",
		"..",
		"src",
		"receptionist",
		"owner_alerts.js",
	].join("/");
	loading ??= import(/* @vite-ignore */ specifier).then(
		(m: Record<string, unknown>) =>
			typeof m.createOwnerAlerts === "function"
				? (m as unknown as OwnerAlertsModule)
				: undefined,
		() => undefined,
	);
	return loading;
}

/** The seam's module; a test that needs it fails here, naming it, while it does not exist. */
export async function requireOwnerAlerts(): Promise<OwnerAlertsModule> {
	const found = await loadOwnerAlerts();
	if (found === undefined)
		throw new Error(
			`the drain seam is missing: ${OWNER_ALERTS_MODULE} must export createOwnerAlerts(options) returning { drain, close, in_flight }`,
		);
	return found;
}

/** Session or brain-app dependencies with the seam added (absent while it does not exist). */
export function withOwnerAlerts<T extends object>(
	deps: T,
	alerts: OwnerAlerts | undefined,
): T {
	return alerts === undefined ? deps : { ...deps, owner_alerts: alerts };
}

/** A gate a test opens by hand. */
export interface Gate {
	readonly promise: Promise<void>;
	readonly opened: boolean;
	open(): void;
}

export function gate(): Gate {
	let open: () => void = () => {};
	let opened = false;
	const promise = new Promise<void>((resolve) => {
		open = () => {
			opened = true;
			resolve();
		};
	});
	return {
		promise,
		get opened() {
			return opened;
		},
		open: () => open(),
	};
}

/** Records every uncaught exception and unhandled rejection until `stop()`. */
export function processWatch(): {
	readonly uncaught: unknown[];
	readonly unhandled: unknown[];
	stop(): void;
} {
	const uncaught: unknown[] = [];
	const unhandled: unknown[] = [];
	const onException = (error: unknown) => uncaught.push(error);
	const onRejection = (reason: unknown) => unhandled.push(reason);
	process.on("uncaughtException", onException);
	process.on("unhandledRejection", onRejection);
	return {
		uncaught,
		unhandled,
		stop() {
			process.off("uncaughtException", onException);
			process.off("unhandledRejection", onRejection);
		},
	};
}

/** A logger that keeps what it is given. */
export function captureSessionLogger(): {
	readonly entries: { fields: Record<string, unknown>; message: string }[];
	readonly logger: SessionLogger;
} {
	const entries: { fields: Record<string, unknown>; message: string }[] = [];
	return {
		entries,
		logger: { warn: (fields, message) => entries.push({ fields, message }) },
	};
}
