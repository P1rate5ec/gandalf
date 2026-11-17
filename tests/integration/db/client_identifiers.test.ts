import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import * as client from "../../../src/db/client.js";
import { inChain, openPg, rejection } from "../../support/db_edge.js";
import {
	errorAction,
	type FakePgServer,
	OK,
	startFakePgServer,
} from "../../support/fake_pg_server.js";
import { placesCarrying } from "../../support/leak_scan.js";

/**
 * DR2-2 (D-031, fix round 2): what the cleaned driver error keeps of `constraint`, `table`
 * and `column`. The rule: an ordinary SQL identifier, a letter or underscore followed by
 * letters, digits, underscores or dollar signs, at most 63 characters, is kept; anything
 * else is dropped. A server error raised by hand (a trigger, a function) can put a value in
 * those fields; a value that has the shape of an identifier would still be kept (no
 * migration raises such an error; docs/limitations.md says triggers must not).
 */

const TEST = { timeout: 20_000 };
const PLANT = "+15550004444";

const KEPT = [
	"c_phone_key",
	"calls",
	"Mixed_Case1",
	"_leading",
	"with$dollar",
	"a".repeat(63),
];
const DROPPED = [
	`c-${PLANT}`,
	`tb-${PLANT}`,
	"with space",
	'quo"te',
	"1starts_with_digit",
	"a".repeat(64),
	"café",
	"dot.ted",
	"",
];

let fake: FakePgServer | undefined;
const handles: { close(): Promise<void> }[] = [];

afterEach(async () => {
	for (const h of handles.splice(0)) await h.close().catch(() => undefined);
	await fake?.close();
	fake = undefined;
});

describe("DR2-2 the identifier guard on constraint, table and column", () => {
	test(
		"DR2-2 an ordinary identifier is kept, anything else is dropped (fake server)",
		TEST,
		async () => {
			let value = "";
			fake = await startFakePgServer({
				respond: (s) =>
					s.includes("fail_me")
						? errorAction("23505", "ERROR", {
								constraint: value,
								table: value,
								column: value,
							})
						: OK,
			});
			const handle = await openPg(fake.url());
			handles.push(handle);
			for (const [candidate, kept] of [
				...KEPT.map((v) => [v, true] as const),
				...DROPPED.map((v) => [v, false] as const),
			]) {
				value = candidate;
				const { error } = await rejection(() =>
					handle.db.execute(sql`select fail_me()`),
				);
				const driver = inChain(error, "DatabaseError");
				for (const field of ["constraint", "table", "column"])
					expect(driver?.[field], `${field}=${JSON.stringify(candidate)}`).toBe(
						kept ? candidate : undefined,
					);
			}
		},
	);

	test(
		"DR2-2 a raised error carrying a value in those fields keeps none of it (embedded database)",
		TEST,
		async () => {
			const handle = await client.createDatabase({});
			handles.push(handle);
			await handle.db.execute(
				sql.raw(
					"create function boom(x text) returns void language plpgsql as $f$ begin raise exception using errcode = '23505', message = 'm-' || x, detail = 'd-' || x, hint = 'h-' || x, constraint = 'c-' || x, table = 'tb-' || x, column = 'col-' || x; end $f$",
				),
			);
			await handle.db.execute(
				sql.raw(
					"create function plain() returns void language plpgsql as $f$ begin raise exception using errcode = '23505', constraint = 'plain_key', table = 'plain_table', column = 'plain_column'; end $f$",
				),
			);
			const { error } = await rejection(() =>
				handle.db.execute(sql`select boom(${PLANT})`),
			);
			expect(placesCarrying(error, PLANT)).toEqual([]);
			const driver = inChain(error, "DatabaseError");
			expect(driver?.code).toBe("23505");
			expect(driver?.constraint).toBeUndefined();
			expect(driver?.table).toBeUndefined();
			expect(driver?.column).toBeUndefined();
			const plain = inChain(
				(await rejection(() => handle.db.execute(sql`select plain()`))).error,
				"DatabaseError",
			);
			expect(plain?.constraint).toBe("plain_key");
			expect(plain?.table).toBe("plain_table");
			expect(plain?.column).toBe("plain_column");
		},
	);
});
