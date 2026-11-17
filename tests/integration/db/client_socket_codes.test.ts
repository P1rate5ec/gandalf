import { constants } from "node:os";
import { describe, expect, test } from "vitest";
import * as classify from "../../../src/db/classify.js";
import { DatabaseUnavailableError } from "../../../src/db/errors.js";
import { isDatabaseUnavailable } from "../../../src/receptionist/dependency_error.js";

/**
 * DR-9 (D-031): the socket error codes the database client treats as "connection lost"
 * and the list the receptionist's outage path recognises (src/receptionist/dependency_error.ts,
 * another lane's file, read here only through its exported function) agree.
 *
 * The receptionist's list is recovered by probing `isDatabaseUnavailable` with every errno
 * name Node knows plus the resolver codes. Every code the receptionist recognises is one the
 * client treats as lost. The client's list is wider by exactly the codes pinned below; the
 * client never hands a raw socket error out (it wraps each into a typed 08006 error), so
 * those reach the outage path through the typed error, which this test also proves.
 */

const CANDIDATES = [
	...Object.keys(constants.errno),
	"ENOTFOUND",
	"EAI_AGAIN",
	"EAI_FAIL",
	"EAI_NONAME",
];

/** The codes the client knows and the receptionist's list does not (reported, D-031 DR-9). */
const CLIENT_ONLY = [
	"EAI_AGAIN",
	"ECONNABORTED",
	"EHOSTDOWN",
	"ENETDOWN",
	"ENETUNREACH",
];

const recognised = (code: string) =>
	isDatabaseUnavailable(Object.assign(new Error("socket"), { code }));

describe("DR-9 the client's connection-lost socket codes and the outage path agree", () => {
	const client = [
		...((classify as { CONNECTION_LOST_SOCKET_CODES?: Iterable<string> })
			.CONNECTION_LOST_SOCKET_CODES ?? []),
	].sort();
	const receptionist = CANDIDATES.filter(recognised).sort();

	test("DR-9 every code the receptionist recognises is one the client treats as lost", () => {
		expect(receptionist.length).toBeGreaterThan(0);
		for (const code of receptionist) expect(client, code).toContain(code);
	});

	test("DR-9 the client's list is wider by exactly the pinned codes", () => {
		expect(client.filter((code) => !receptionist.includes(code))).toEqual(
			CLIENT_ONLY,
		);
	});

	test("DR-9 each of the client's codes reaches the outage path as the typed error", () => {
		for (const code of client) {
			const typed = new DatabaseUnavailableError("connection_lost", code);
			expect(isDatabaseUnavailable(typed), code).toBe(true);
			expect(typed.sourceCode).toBe(code);
		}
	});
});
