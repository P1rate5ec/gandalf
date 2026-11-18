// Sweep SB-1, fix round 1: a child process for the take-over race (sb1r1_break_race_processes).
// It loads the start lock, prints `ready`, then for each line `go <directory>` takes the start-up
// lock of that directory and prints `result <json>`; for `release` it releases what it holds and
// prints `released`. It exits on its own when its stdin ends.
import { createInterface } from "node:readline";
import {
	type SpoolStartLockResult,
	takeSpoolStartLock,
} from "../../../src/adapters/spool/start_lock.js";

let held: SpoolStartLockResult | undefined;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
	void (async () => {
		if (line.startsWith("go ")) {
			held = await takeSpoolStartLock(line.slice(3));
			const shown =
				held.status === "held"
					? { status: "held", token: held.lock.token }
					: held;
			process.stdout.write(`result ${JSON.stringify(shown)}\n`);
		} else if (line === "release") {
			if (held?.status === "held") await held.lock.release();
			held = undefined;
			process.stdout.write("released\n");
		}
	})();
});
process.stdout.write("ready\n");
