// Task 13b fix round 1, Part G extended: the spool_mode_entered warning and the spend cap
// check's error_class (its warning and its audit) record the error's constructor name, so a
// wrapped driver error (whose `name` is "Error") is told apart; never the error's message.
import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SessionLogger } from "../../../src/receptionist/types.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { startCall } from "../../../src/services/calls.js";
import type * as CapsModule from "../../../src/services/spend_caps.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import {
	auditOf,
	CALLER,
	collect,
	type Harness,
	openSession,
} from "./support.js";

vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return { ...actual, startCall: vi.fn(actual.startCall) };
});
vi.mock("../../../src/services/spend_caps.js", async (importActual) => {
	const actual = await importActual<typeof CapsModule>();
	return { ...actual, checkSpendCaps: vi.fn(actual.checkSpendCaps) };
});

let h: Harness | undefined;
afterEach(async () => {
	vi.mocked(startCall).mockReset();
	vi.mocked(checkSpendCaps).mockReset();
	await h?.close();
	h = undefined;
});

interface Recorded {
	level: string;
	args: unknown[];
}

function recordingLogger(): { logger: SessionLogger; recorded: Recorded[] } {
	const recorded: Recorded[] = [];
	const record =
		(level: string) =>
		(...args: unknown[]) => {
			recorded.push({ level, args });
		};
	const sink = {
		warn: record("warn"),
		info: record("info"),
		error: record("error"),
		debug: record("debug"),
	};
	return { logger: sink, recorded };
}

function warnsOf(recorded: Recorded[], event: string): Recorded[] {
	return recorded.filter(
		(r) =>
			r.level === "warn" &&
			(r.args[0] as { event?: unknown } | undefined)?.event === event,
	);
}

/** A wrapped driver error: its `name` is "Error"; its message carries the query and a caller value. */
function wrappedDriverError(): Error {
	const error = new DrizzleQueryError(
		"select count(*) from calls where from_e164 = $1",
		[CALLER],
		new Error("driver said no"),
	);
	expect(error.name).toBe("Error");
	return error;
}

function expectNoMessage(value: unknown): void {
	const json = JSON.stringify(value);
	expect(json).not.toContain("from calls");
	expect(json).not.toContain("driver said no");
	expect(json).not.toContain(CALLER);
}

describe("spool_mode_entered and the cap check record the error's class name (Task 13b Part G extended)", () => {
	test("a wrapped driver error at the greeting: spool_mode_entered names DrizzleQueryError", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger });
		vi.mocked(startCall).mockRejectedValueOnce(wrappedDriverError());
		await collect(h.session.greet());
		await h.session.end("caller_hangup");
		const entered = warnsOf(recorded, "spool_mode_entered");
		expect(entered).toHaveLength(1);
		expect(entered[0]?.args[0]).toMatchObject({
			event: "spool_mode_entered",
			reason: "greeting_failed",
			error_class: "DrizzleQueryError",
		});
		for (const entry of recorded) expectNoMessage(entry.args);
	});

	test("a wrapped driver error in the cap check: the warning and the audit name DrizzleQueryError", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger, is_simulated: false });
		vi.mocked(checkSpendCaps).mockRejectedValueOnce(wrappedDriverError());
		await collect(h.session.greet());
		const failed = warnsOf(recorded, "spend_cap_check_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]?.args[0]).toMatchObject({
			event: "spend_cap_check_failed",
			error_class: "DrizzleQueryError",
		});
		const audits = (await auditOf(h.db)).filter(
			(a) => a.action === "spend_cap_check_failed",
		);
		expect(audits).toHaveLength(1);
		expect(audits[0]?.data).toEqual({ error_class: "DrizzleQueryError" });
		for (const entry of recorded) expectNoMessage(entry.args);
		expectNoMessage(audits);
	});

	test("control: a plain Error still records Error in both places", async () => {
		const { logger, recorded } = recordingLogger();
		h = await openSession({ logger, is_simulated: false });
		vi.mocked(checkSpendCaps).mockRejectedValueOnce(new Error("no"));
		await collect(h.session.greet());
		expect(
			warnsOf(recorded, "spend_cap_check_failed")[0]?.args[0],
		).toMatchObject({ error_class: "Error" });
		const audits = (await auditOf(h.db)).filter(
			(a) => a.action === "spend_cap_check_failed",
		);
		expect(audits[0]?.data).toEqual({ error_class: "Error" });
	});
});
