/**
 * The follow-up page of `pnpm testdrive` (src/http/phone/due_app.ts): the owner's engine over the
 * test drive's own database, with a clock that can be moved forward. Loopback only; the engine's
 * one sender is the local outbox, so nothing is ever sent. A process of its own: the brain and
 * the test phone reach none of it (CLAUDE.md invariant 1). The loop of `pnpm clock` runs here,
 * because the moved clock lives in this process's memory.
 */
import { describeFailure } from "../db/describe_failure.js";
import { FOLLOW_UP_CLOCK_LOCK, takeSessionLock } from "../db/session_lock.js";
import { buildDueApp } from "../http/phone/due_app.js";
import { createDueControl } from "../services/follow_ups/due_control.js";
import { seedTestDriveOffice } from "../services/office/test_drive_seed.js";
import { runClockCommand } from "./clock.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
import { serviceDeps } from "./service_deps.js";
import { stoppableWait } from "./stoppable_wait.js";
import {
	loadTestdriveBusiness,
	testdriveRefusal,
} from "./testdrive_business.js";

async function main(): Promise<void> {
	const refusal = testdriveRefusal(process.env);
	if (refusal !== undefined) {
		process.stderr.write(`follow-ups: ${refusal}\n`);
		process.exitCode = 1;
		return;
	}
	const port = Number(process.env.FOLLOW_UPS_PORT ?? "4311");
	const config = loadTestdriveBusiness();
	// The brain migrates; this process only reads and writes.
	const handle = await openDatabase({
		...process.env,
		DATABASE_MIGRATE: "off",
	});
	const deps = serviceDeps(handle.db, config, process.env.SITE_LINK_SECRET);
	if (await seedTestDriveOffice(deps))
		process.stdout.write("office: fictional test data added.\n");
	const control = createDueControl(deps);
	const app = buildDueApp({
		host: `127.0.0.1:${port}`,
		timezone: config.locale.timezone ?? "UTC",
		...control,
	});
	const { wait, stopped, stop } = stoppableWait();
	/* Beside the page, not before it: a clock that will not start leaves the page up and says why.
	   The heartbeat is in real time (`deps`); only the pass is at the moved clock. */
	const loop = runClockCommand([], {
		deps,
		pass: control.pass,
		lock: () =>
			takeSessionLock(
				{ connectionString: process.env.DATABASE_URL ?? "" },
				FOLLOW_UP_CLOCK_LOCK,
			),
		wait,
		stopped,
		again: "Run what is due on the page, or start the test drive again",
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	}).catch((error: unknown) => {
		process.stderr.write(`clock: failed: ${describeFailure(error)}\n`);
	});
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			// A pass under way is finished before its database is closed.
			stop();
			void loop
				.then(() => app.close())
				.then(() => handle.close())
				.then(() => process.exit(0));
		});
	await app.listen({ host: "127.0.0.1", port });
	process.stdout.write(`follow-ups (simulated): http://127.0.0.1:${port}\n`);
}

if (isDirectRun(import.meta.url)) await runCli("follow-ups", main);
