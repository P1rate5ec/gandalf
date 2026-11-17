// Sweep SB-1: a tiny brain for the two-process proofs. It does what `pnpm brain` does with its
// spool directory, in the same order, without a real model or a database server: the spool
// adapter's start-up check, the start-up lock through the brain command's own step
// (src/cli/brain_spool_lock.ts; refused: one line on stderr, exit 1, before it listens), then the
// real brain app (embedded database, scripted model) built with the lock and listening on a free
// local port. It prints `listening` once it listens. A line `close` on stdin closes the app (the
// lock is released on the app's close path) and the database, and then the process is left to
// exit ON ITS OWN: nothing calls process.exit, so an exit proves nothing holds the event loop.
//
// argv: <spool directory>. Log lines (JSON) go to stdout.
import { createInterface } from "node:readline";
import { createLogger } from "../../../src/adapters/logging/logger.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { takeBrainSpoolLock } from "../../../src/cli/brain_spool_lock.js";
import { createBrainFixture } from "../http/brain_support.js";

async function main(): Promise<void> {
	const directory = process.argv[2];
	if (directory === undefined) {
		process.exitCode = 3;
		return;
	}
	const logger = createLogger({ level: "info" }, process.stdout);
	const spool = new FileLeadSpool(directory);
	const problem = await spool.startupProblem();
	if (problem !== undefined) {
		process.stderr.write(`brain: refusing to start. ${problem}\n`);
		process.exitCode = 1;
		return;
	}
	const lock = await takeBrainSpoolLock(spool, {
		stderr: (text) => process.stderr.write(text),
		logger,
	});
	if (lock === undefined) {
		process.exitCode = 1;
		return;
	}
	const fixture = await createBrainFixture();
	const app = fixture.build({ spool, spool_lock: lock, logger });
	await app.listen({ host: "127.0.0.1", port: 0 });
	process.stdout.write("listening\n");
	const lines = createInterface({ input: process.stdin });
	lines.on("line", (line) => {
		if (line.trim() !== "close") return;
		lines.close();
		// Closes every app the fixture built (this one included) and the embedded database.
		void fixture.close();
	});
}

main().catch(() => {
	process.exitCode = 3;
});
