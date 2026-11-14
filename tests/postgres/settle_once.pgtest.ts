import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { auditEvents, contacts, tasks } from "../../src/db/schema.js";
import { appendTurn, startCall } from "../../src/services/calls.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import {
	noteReadBackSpoken,
	propose,
} from "../../src/services/pending_actions.js";
import { closeApi } from "../integration/services/close_unfinished_support.js";
import { createScratchPg, pgServiceDeps, type ScratchPg } from "./support.js";

// Wave 2 task 13, fix round 1, ruling U.3 (review Minor 2): the store-once settle under the call
// lock, on two real server sessions at once, which PGlite's single connection cannot show. Two
// end paths (say a call end and a sweep) settle the same call together: exactly one unverified
// contact, one store audit, one review task and one follow-up task. Run only through
// `pnpm test:pg`; NOT RUN on this machine (no PostgreSQL), reported BLOCKED.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

let scratch: ScratchPg;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});

afterAll(async () => {
	await scratch?.drop();
});

test("U.3: two sessions settle the same call at once: one contact, one store, one review task, one follow-up task", async () => {
	const connA = scratch.connect("owner", 1);
	const connB = scratch.connect("owner", 1);
	try {
		const depsA = pgServiceDeps(connA.db, {
			locale: { default_country: "CA" },
		});
		const depsB: ServiceDeps = {
			...pgServiceDeps(connB.db, { locale: { default_country: "CA" } }),
			ids: new SequentialIdGenerator(1_000_000),
		};
		const { call } = await startCall(depsA, {
			provider: "sim",
			provider_call_id: "settle-once",
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		});
		await appendTurn(depsA, call.id, {
			role: "caller",
			kind: "speech",
			text: "hello",
		});
		const read_back = "I have your name as Zed Testfake.";
		// The details are superseded by a booking proposal (not by the caller): both unfinished.
		await propose(depsA, {
			call_id: call.id,
			tool_name: "save_caller_details",
			payload: { full_name: "Zed Testfake", phone_e164: "+14165550188" },
			read_back,
		});
		await noteReadBackSpoken(depsA, {
			call_id: call.id,
			turn_row_id: null,
			spoken_text: read_back,
		});
		await propose(depsA, {
			call_id: call.id,
			tool_name: "book_appointment",
			payload: { starts_at: "2030-01-08T15:00:00.000Z" },
			read_back: "Tuesday at ten.",
		});
		const { closeUnfinishedActions } = await closeApi();
		const [a, b] = await Promise.all([
			closeUnfinishedActions(depsA, call.id),
			closeUnfinishedActions(depsB, call.id),
		]);
		expect(a.closed + b.closed).toBe(1); // the one proposed booking, closed once
		expect(await connA.db.select().from(contacts)).toHaveLength(1);
		const stores = await connA.db
			.select()
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.callId, call.id),
					eq(auditEvents.action, "contact_details_saved_unverified"),
				),
			);
		expect(stores).toHaveLength(1);
		const owned = await connA.db
			.select()
			.from(tasks)
			.where(eq(tasks.callId, call.id));
		expect(owned.map((t) => t.kind).sort()).toEqual([
			"follow_up",
			"review_unverified",
		]);
	} finally {
		await connA.close();
		await connB.close();
	}
});
