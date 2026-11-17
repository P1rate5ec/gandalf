import { sql } from "drizzle-orm";
import { openPg } from "./db_edge.js";

/**
 * Child process for tests/integration/db/client_close.test.ts (DR-3). Connects to the
 * parent's fake server on the port given, runs one query, closes the handle and prints
 * `closed`. Nothing else is left to run, so the process must then exit by itself; a socket
 * that `close()` left open would keep it alive.
 */
const port = Number(process.argv[2]);
const handle = await openPg(`postgres://fakeuser:pw@127.0.0.1:${port}/fakedb`, {
	logger: { warn: () => undefined },
});
await handle.db.execute(sql`select 1`);
await handle.close();
process.stdout.write("closed\n");
