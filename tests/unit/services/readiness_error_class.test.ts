// Review DR2 (ruling 12): the readiness probe reports a failure's class through
// `printableClass` (src/db/errors.ts), the one function that refuses a forged class name: a
// constructor named like a host or a sentence is "Error", never echoed.
import { describe, expect, test } from "vitest";
import type { DbOrTx } from "../../../src/services/deps.js";
import { checkDatabase } from "../../../src/services/readiness.js";

const failing = (error: unknown) =>
	({ execute: () => Promise.reject(error) }) as unknown as DbOrTx;

describe("checkDatabase", () => {
	test("an ordinary error is reported by its class", async () => {
		expect(await checkDatabase(failing(new TypeError("secret")))).toEqual({
			ok: false,
			code: "database_unavailable",
			error_class: "TypeError",
		});
	});
	test("a forged constructor name is never echoed", async () => {
		const Forged = {
			"db.internal.example password=hunter2": class extends Error {},
		}["db.internal.example password=hunter2"] as new () => Error;
		const got = await checkDatabase(failing(new Forged()));
		expect(got).toEqual({
			ok: false,
			code: "database_unavailable",
			error_class: "Error",
		});
	});
});
