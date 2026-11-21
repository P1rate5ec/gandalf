import { parseArgs } from "node:util";
import type { ExpectBrain } from "../services/preflight/checks_spool.js";
import type { PreflightMode } from "../services/preflight/report.js";

/*
 * `pnpm preflight`: its name, usage line and options. `--for live`: about to take a real call.
 * `--expect-brain stopped|running`: which moment it is for the lock line (review DR2-20).
 */

/** The script's name in package.json: the command is `pnpm preflight`. */
export const SCRIPT_NAME = "preflight";
export const USAGE_EXIT = 2;
export const COULD_NOT_RUN_EXIT = 3;
export const USAGE = `usage: pnpm ${SCRIPT_NAME} [--for live] [--expect-brain stopped|running] [--json]\n`;

export interface Options {
	mode: PreflightMode;
	json: boolean;
	expectBrain: ExpectBrain | undefined;
}

export function parseOptions(argv: string[]): Options | undefined {
	try {
		const { values } = parseArgs({
			args: argv,
			options: {
				for: { type: "string" },
				json: { type: "boolean" },
				"expect-brain": { type: "string", multiple: true },
			},
			strict: true,
			allowPositionals: false,
		});
		if (values.for !== undefined && values.for !== "live") return undefined;
		const expected = values["expect-brain"] ?? [];
		const [expectBrain] = expected;
		if (
			expected.length > 1 ||
			(expectBrain !== undefined &&
				expectBrain !== "stopped" &&
				expectBrain !== "running")
		)
			return undefined;
		return {
			mode: values.for === "live" ? "live" : "default",
			json: values.json === true,
			expectBrain,
		};
	} catch {
		return undefined;
	}
}
