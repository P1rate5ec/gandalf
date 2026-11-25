/**
 * The follow-up page of `pnpm testdrive` (src/http/phone/due_app.ts): the owner's engine over the
 * test drive's own database, with a clock that can be moved forward. Loopback only; the engine's
 * one sender is the local outbox, so nothing is ever sent. A process of its own: the brain and
 * the test phone reach none of it (CLAUDE.md invariant 1).
 */
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { buildDueApp } from "../http/phone/due_app.js";
import { createDueControl } from "../services/follow_ups/due_control.js";
import { seedTestDriveOffice } from "../services/office/test_drive_seed.js";
import { createBookingLinks } from "../services/website/booking_links.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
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
	const deps = {
		db: handle.db,
		clock: new SystemClock(),
		ids: new RandomIdGenerator(),
		config,
		booking_links: createBookingLinks(
			config,
			process.env.SITE_LINK_SECRET || undefined,
		),
	};
	if (await seedTestDriveOffice(deps))
		process.stdout.write("office: fictional test data added.\n");
	const control = createDueControl(deps);
	const app = buildDueApp({
		host: `127.0.0.1:${port}`,
		timezone: config.locale.timezone ?? "UTC",
		...control,
	});
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			void app
				.close()
				.then(() => handle.close())
				.then(() => process.exit(0));
		});
	await app.listen({ host: "127.0.0.1", port });
	process.stdout.write(`follow-ups (simulated): http://127.0.0.1:${port}\n`);
}

if (isDirectRun(import.meta.url)) await runCli("follow-ups", main);
