// D-030 round 3, CAP-12: run synchronously (spawnSync) from inside the owner alert's
// transaction, this child stands in for a stalled event loop. It waits for a CONDITION, never
// for an amount of time: it looks for the scratch database's one backend that is idle in a
// transaction whose last statement read the tasks table (the alert's look-up for an alert
// already written; no other transaction of a capped greeting reads that table), then either
// waits until the server has ended it (mode "wait": the client's idle-in-transaction limit) or
// ends it itself and waits until it is gone (mode "terminate": an operator's kill).
//
// argv: <mode> <database>. Exit 0: done; 2: no such backend (the caller was not inside the
// alert's transaction; nothing done); 3: a harness failure (code only).
// The admin URL comes from PG_TEST_ADMIN_URL and is never printed.
import pg from "pg";

const [mode, database] = process.argv.slice(2);
const admin = process.env.PG_TEST_ADMIN_URL;

async function main(): Promise<number> {
	if ((mode !== "wait" && mode !== "terminate") || !database || !admin)
		return 3;
	const url = new URL(admin);
	url.pathname = `/${database}`;
	const client = new pg.Client({ connectionString: url.toString() });
	client.on("error", () => undefined);
	await client.connect();
	try {
		const idle = async (): Promise<number[]> =>
			(
				await client.query(
					"select pid from pg_stat_activity where datname = $1 and state = 'idle in transaction' and query ~* 'from \"tasks\"' and pid <> pg_backend_pid()",
					[database],
				)
			).rows.map((r: { pid: number }) => Number(r.pid));
		const found = await idle();
		const pid = found[0];
		if (found.length !== 1 || pid === undefined) return 2;
		if (mode === "terminate")
			await client.query("select pg_terminate_backend($1)", [pid]);
		for (;;) {
			const alive = await client.query(
				"select 1 from pg_stat_activity where pid = $1",
				[pid],
			);
			if (alive.rows.length === 0) return 0;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	} finally {
		await client.end().catch(() => undefined);
	}
}

main().then(
	(code) => process.exit(code),
	() => process.exit(3),
);
