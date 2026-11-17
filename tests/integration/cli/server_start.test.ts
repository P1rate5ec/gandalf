import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { describe, expect, test } from "vitest";
import * as serverStart from "../../../src/cli/server_start.js";
import { createDatabase } from "../../../src/db/client.js";

/**
 * DR-4 (logger) and DR2-1 (D-031, fix round 2) for the two servers. The brain needs a live
 * model key and the admin server a login file, both Bobby's, so neither is started here:
 * the closing step they share is proved on a real Fastify app and an open database handle,
 * and the source of each server is pinned to use it and to give the database its logger.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

type Closer = (
	...opened: ({ close(): Promise<unknown> } | undefined)[]
) => Promise<void>;
const closeAfterFailedStart = (
	serverStart as unknown as { closeAfterFailedStart?: Closer }
).closeAfterFailedStart;

describe("DR2-1 a server whose start fails closes the app and the database", () => {
	test("DR2-1 listen on a taken port: the app and the database handle are both closed", {
		timeout: 30_000,
	}, async () => {
		expect(closeAfterFailedStart).toBeTypeOf("function");
		const taken = createServer();
		await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
		const address = taken.address();
		const port = typeof address === "object" && address ? address.port : 0;
		const handle = await createDatabase({});
		const app = Fastify();
		try {
			const failed = await app.listen({ host: "127.0.0.1", port }).then(
				() => undefined,
				(error: unknown) => error,
			);
			expect((failed as { code?: unknown }).code).toBe("EADDRINUSE");
			await closeAfterFailedStart?.(app, handle);
			expect(handle.health()).toEqual({ ok: false, reason: "closed" });
			expect(app.server.listening).toBe(false);
		} finally {
			await new Promise<void>((resolve) => taken.close(() => resolve()));
			await handle.close();
		}
	});

	test("DR2-1 closes in order, skips what was never opened, and a failing close does not stop the rest", async () => {
		const order: string[] = [];
		await closeAfterFailedStart?.(
			undefined,
			{
				close: async () => {
					order.push("app");
					throw new Error("app close failed");
				},
			},
			{
				close: async () => {
					order.push("database");
				},
			},
		);
		expect(order).toEqual(["app", "database"]);
	});
});

describe("DR-4 and DR2-1 both servers use them", () => {
	for (const file of ["src/cli/brain_server.ts", "src/cli/admin_server.ts"]) {
		test(`${file} gives the database its logger and closes everything on a failed start`, () => {
			const source = readFileSync(`${ROOT}/${file}`, "utf8");
			expect(source).toContain("openDatabase(process.env, { logger })");
			expect(source).toMatch(
				/catch \(error\) \{\s*await closeAfterFailedStart\(app, handle\);\s*throw error;/,
			);
		});
	}
});
