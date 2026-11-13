import { describe, expect, test } from "vitest";
import { runtimeRoleStatements } from "../../../src/db/runtime_role.js";

// The seven statements are copy fixed by the plan (Task 6, "Grants"). An exact array
// match means a statement that grants more (DELETE, TRUNCATE, TRIGGER, UPDATE on an
// append-only table) or drops one fails this test.
const EXPECTED = [
	"REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
	'GRANT USAGE ON SCHEMA public TO "nick_runtime";',
	'GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO "nick_runtime";',
	// Amendment 2 (B2): schema-qualified, so a decoy schema first on the owner's
	// search_path cannot take the revoke.
	'REVOKE UPDATE ON TABLE public."audit_events", public."negotiation_events" FROM "nick_runtime";',
	'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "nick_runtime";',
	'ALTER DEFAULT PRIVILEGES FOR ROLE "nick_owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO "nick_runtime";',
	'ALTER DEFAULT PRIVILEGES FOR ROLE "nick_owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "nick_runtime";',
];

const BAD_NAMES = ["Nick", "a;drop", "", "a".repeat(64)];

describe("runtimeRoleStatements", () => {
	test("builds exactly the seven grant statements for nick_runtime and nick_owner", () => {
		expect(
			runtimeRoleStatements({
				runtime_role: "nick_runtime",
				owner_role: "nick_owner",
			}),
		).toEqual(EXPECTED);
	});

	test.each(BAD_NAMES)("throws for the runtime role name %j", (name) => {
		expect(() =>
			runtimeRoleStatements({ runtime_role: name, owner_role: "nick_owner" }),
		).toThrow();
	});

	test.each(BAD_NAMES)("throws for the owner role name %j", (name) => {
		expect(() =>
			runtimeRoleStatements({ runtime_role: "nick_runtime", owner_role: name }),
		).toThrow();
	});

	// Amendment 2 (B3): pg_ is reserved for predefined roles; ROLE_NAME itself is unchanged.
	test.each(["pg_runtime", "pg_read_server_files"])(
		"throws for the pg_-prefixed runtime role name %j",
		(name) => {
			expect(() =>
				runtimeRoleStatements({ runtime_role: name, owner_role: "nick_owner" }),
			).toThrow();
		},
	);

	test.each(["pg_owner", "pg_database_owner"])(
		"throws for the pg_-prefixed owner role name %j",
		(name) => {
			expect(() =>
				runtimeRoleStatements({
					runtime_role: "nick_runtime",
					owner_role: name,
				}),
			).toThrow();
		},
	);

	test("throws when the runtime and owner roles are the same", () => {
		expect(() =>
			runtimeRoleStatements({
				runtime_role: "nick_runtime",
				owner_role: "nick_runtime",
			}),
		).toThrow();
	});
});
