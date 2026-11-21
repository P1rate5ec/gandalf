import type { Clock } from "../adapters/clock/port.js";
import type { IdGenerator } from "../adapters/ids/port.js";
import { type BusinessConfig, loadBusinessConfig } from "../config/business.js";
import type { Database } from "../db/client.js";
import { recordAudit } from "./audit.js";
import { inTransaction, type ServiceDeps } from "./deps.js";

/*
 * Wave 3, task 2a: what a command that runs calls does with the business configuration before
 * it takes its first call.
 *
 * 1. The scheduling start-up refusal (plan review W3P-5). Until appointment types are built
 *    (K-01, task 7), a call with scheduling enabled books any slot on the caller's agreement,
 *    with no owner rule for the kind of appointment. So the command that serves real calls does
 *    not start with `scheduling.enabled: true`; a local chat is warned and starts.
 * 2. The coercion audit (design 5.2). Every value the loader replaced by a stricter one is
 *    written to the audit trail at each start, and named (its path only) in one warning.
 *
 * The refusal is on the entrypoint, not on the brain app: the simulator, the evaluation harness
 * and the tests build their services themselves and keep running with scheduling enabled. A new
 * command that built the brain app without `prepareServices` would not be guarded; a wiring test
 * (tests/integration/services/w3_config_coercion_audit.test.ts) holds that there is none.
 */

/**
 * What the operator reads when the call server will not start: what is wrong, why, and the one
 * change to make. Fixed text, no value from the file. It names the shipped file because both
 * commands that come through here load that file.
 */
export const SCHEDULING_NOT_READY_LINE =
	"The business configuration sets scheduling.enabled to true, but the call server cannot take bookings yet: appointment types are not built, so a real call would book any appointment without the owner's rule for it. Set scheduling.enabled to false in config/business/business.yaml.";

/** Thrown at start-up, before anything is written. Its message is the fixed line and nothing else. */
export class SchedulingNotReady extends Error {
	constructor() {
		super(SCHEDULING_NOT_READY_LINE);
		this.name = "SchedulingNotReady";
	}
}

const COERCED_ACTION = "config_value_coerced";

/** The one warning for coerced values: the settings' paths, never a value. */
function coercionWarning(paths: readonly string[]): string {
	return `The business configuration has settings that were replaced by a stricter value (each is in the audit trail as ${COERCED_ACTION}): ${paths.join(", ")}.`;
}

/**
 * Writes one `config_value_coerced` audit row per note of `deps.config.coerced` (the system as
 * the actor, no call, the note as the data) and returns how many. All of them or none.
 */
export async function auditConfigCoercions(deps: ServiceDeps): Promise<number> {
	const notes = deps.config.coerced;
	if (notes.length === 0) return 0;
	const at = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		for (const note of notes) {
			await recordAudit(tx, {
				actor_type: "system",
				action: COERCED_ACTION,
				call_id: null,
				data: { path: note.path, from: note.from, to: note.to },
				at,
			});
		}
	});
	return notes.length;
}

export interface PrepareServicesInput {
	readonly db: Database;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	readonly config_path: string;
	/** True only for the command that answers real callers (`pnpm brain`). */
	readonly serves_real_calls: boolean;
	/** Receives each warning as one line of fixed text and setting paths, with no line break. */
	readonly warn: (line: string) => void;
	/** Reads the configuration; `loadBusinessConfig` unless a test gives another. */
	readonly load?: (path: string) => BusinessConfig;
}

/**
 * Loads the business configuration and builds the services of a command that runs calls.
 * Refuses first: with scheduling enabled it throws `SchedulingNotReady` when the command serves
 * real calls (nothing was written, nothing was warned) and warns with the same line when it does
 * not. Then it audits the coerced values, and warns once with their paths when there are any.
 * A configuration that cannot be read or is invalid throws the loader's `ConfigError`.
 */
export async function prepareServices(
	input: PrepareServicesInput,
): Promise<ServiceDeps> {
	const config = (input.load ?? loadBusinessConfig)(input.config_path);
	if (config.scheduling.enabled) {
		if (input.serves_real_calls) throw new SchedulingNotReady();
		input.warn(SCHEDULING_NOT_READY_LINE);
	}
	const services: ServiceDeps = {
		db: input.db,
		clock: input.clock,
		ids: input.ids,
		config,
	};
	if ((await auditConfigCoercions(services)) > 0)
		input.warn(coercionWarning(config.coerced.map((note) => note.path)));
	return services;
}
