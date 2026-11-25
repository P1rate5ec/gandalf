import { afterAll, beforeAll, expect, test } from "vitest";
import { checkRuntimeRole } from "../../src/db/runtime_role.js";
import {
	type BypassScratch,
	openBypassScratch,
} from "./runtime_role_bypass_support.js";

// Task 3b fix round 1 (review Minor 1), real PostgreSQL: an append-only trigger that is
// ALWAYS on public.reject_append_only_change but has a WHEN condition, or the wrong events,
// protects nothing, and the checker must say so (append_only_triggers_not_enabled). The
// PGlite cases (tests/integration/db/runtime_role_trigger_shape.test.ts) prove the logic;
// this proof stays BLOCKED until a server is given. Only the table owner (or a superuser) can
// re-create a trigger: here the admin login does it and the owner shows the harm, inside a
// transaction that is always rolled back. Each test restores the trigger exactly as
// src/db/migrations/0001_constraints_and_triggers.sql creates it, then ENABLE ALWAYS (0005).

// Run only through `pnpm test:pg`, which checks the server first. Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let b: BypassScratch;

beforeAll(async () => {
	b = await openBypassScratch(ADMIN);
});

afterAll(async () => {
	await b?.close([]);
});

/** As 0001 creates it; CREATE OR REPLACE TRIGGER (PostgreSQL 14+) writes tgenabled 'O', so 0005's ALWAYS follows. */
async function restoreAppendOnly(): Promise<void> {
	await b.admin(
		`CREATE OR REPLACE TRIGGER "audit_events_append_only" BEFORE UPDATE OR DELETE ON "audit_events" FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"()`,
	);
	await b.admin(
		"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
	);
}

test("a trigger with a WHEN condition is reported even when it is ALWAYS on the right function", async () => {
	try {
		await b.admin(
			`CREATE OR REPLACE TRIGGER "audit_events_append_only" BEFORE UPDATE OR DELETE ON "audit_events" FOR EACH ROW WHEN (false) EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await b.admin(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		);
		// tgenabled 'A', tgfoid right, tgtype 27, but tgqual is not null: the trigger never
		// calls its function. The owner holds UPDATE as table owner, so the update succeeds.
		expect(
			await b.bypass("owner", "UPDATE audit_events SET action = 'x'"),
		).toBe("ok");
		// Only the trigger changed; every other check is as after the eight statements.
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	} finally {
		await restoreAppendOnly();
	}
	expect(await checkRuntimeRole(b.q, b.roles)).toEqual([]);
	expect(await b.bypass("owner", "UPDATE audit_events SET action = 'x'")).toBe(
		"23001",
	);
});

test("a trigger with the wrong events is reported", async () => {
	try {
		await b.admin(
			`CREATE OR REPLACE TRIGGER "audit_events_append_only" AFTER INSERT ON "audit_events" FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await b.admin(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		);
		// tgtype 5 (ROW + INSERT, AFTER) instead of 27: nothing fires on DELETE. The owner
		// holds DELETE as table owner; the seed row (support) is deleted, then rolled back.
		expect(await b.bypass("owner", "DELETE FROM audit_events")).toBe("ok");
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	} finally {
		await restoreAppendOnly();
	}
	expect(await checkRuntimeRole(b.q, b.roles)).toEqual([]);
	expect(await b.bypass("owner", "DELETE FROM audit_events")).toBe("23001");
});

test("a trigger limited to some columns is reported", async () => {
	const update = "UPDATE audit_events SET action = 'b'";
	try {
		await b.admin(
			`CREATE OR REPLACE TRIGGER "audit_events_append_only" BEFORE UPDATE OF entity_id OR DELETE ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.reject_append_only_change()`,
		);
		await b.admin(
			"ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_append_only",
		);
		// tgtype stays 27 (UPDATE OF is still the UPDATE bit) and tgqual is null, but tgattr
		// lists entity_id: the trigger fires only for updates that name it. The owner holds
		// UPDATE as table owner, so an update of action goes through.
		expect(await b.bypass("owner", update)).toBe("ok");
		expect(await checkRuntimeRole(b.q, b.roles)).toEqual([
			"append_only_triggers_not_enabled",
		]);
	} finally {
		await restoreAppendOnly();
	}
	expect(await checkRuntimeRole(b.q, b.roles)).toEqual([]);
	expect(await b.bypass("owner", update)).toBe("23001");
});
