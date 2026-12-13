// Routines hold the owner's own words and their runs' answers (D-156). Erasing a contact blanks the
// routines and answers that name that contact, and stops those routines for good; the age purge
// blanks the words of routines deleted, and answers finished, before the cutoff.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	contacts,
	ownerRoutineRuns,
	ownerRoutines,
} from "../../../src/db/schema.js";
import {
	deleteRoutine,
	proposeFromWords,
	saveRoutine,
} from "../../../src/services/recurring/routines.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import { DELETED, EXPIRED } from "../../../src/services/retention_markers.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(() => deps.close());

async function save(words: string) {
	const p = proposeFromWords(deps, words);
	if (!p.ok) throw new Error(p.error.code);
	const saved = await saveRoutine(deps, {
		schedule: p.value.schedule,
		instruction: p.value.instruction,
		read_back_sha256: p.value.read_back_sha256,
		via: "owner_phone",
	});
	if (!saved.ok) throw new Error(saved.error.code);
	return saved.value.routine;
}

async function finishedRun(routine_id: string, result: string, at: Date) {
	const id = deps.ids.uuid();
	await deps.db.insert(ownerRoutineRuns).values({
		id,
		routineId: routine_id,
		dueAt: at,
		trigger: "schedule",
		state: "done",
		taskId: deps.ids.uuid(),
		result,
		createdAt: at,
		startedAt: at,
		finishedAt: at,
	});
	return id;
}

const routine = async (id: string) =>
	(
		await deps.db.select().from(ownerRoutines).where(eq(ownerRoutines.id, id))
	)[0];
const run = async (id: string) =>
	(
		await deps.db
			.select()
			.from(ownerRoutineRuns)
			.where(eq(ownerRoutineRuns.id, id))
	)[0];

test("erasing a contact blanks and stops the routines that name them, and only those", async () => {
	const contact = deps.ids.uuid();
	await deps.db.insert(contacts).values({
		id: contact,
		fullName: "Ann Smithers",
		phoneE164: "+14165550123",
	});
	const named = await save(
		"every Monday at 8, ask how Ann Smithers likes the new deck",
	);
	const numbered = await save("every weekday at 4pm, call 416-555-0123 back");
	const other = await save(
		"every Monday at 8, check unpaid invoices and tell me",
	);
	const answer = await finishedRun(
		other.id,
		"Two unpaid: Ann Smithers and Bob Lee.",
		deps.clock.now(),
	);
	const due = deps.ids.uuid();
	await deps.db.insert(ownerRoutineRuns).values({
		id: due,
		routineId: named.id,
		dueAt: deps.clock.now(),
		trigger: "run_now",
		createdAt: deps.clock.now(),
	});

	expect((await deleteContactData(deps, contact, "admin")).ok).toBe(true);

	for (const id of [named.id, numbered.id])
		expect(await routine(id)).toMatchObject({
			instruction: DELETED,
			readBack: DELETED,
			state: "deleted",
			nextRunAt: null,
		});
	expect((await routine(other.id))?.instruction).toBe(
		"check unpaid invoices and tell me",
	);
	expect((await routine(other.id))?.state).toBe("active");
	expect((await run(answer))?.result).toBe(DELETED);
	expect((await run(due))?.state).toBe("cancelled");
});

test("the age purge blanks old deleted routines and old answers, not current ones", async () => {
	const kept = await save(
		"every Monday at 8, check unpaid invoices and tell me",
	);
	const gone = await save("every weekday at 4pm, send me tomorrow's visits");
	expect((await deleteRoutine(deps, gone.id)).ok).toBe(true);
	const oldAnswer = await finishedRun(
		kept.id,
		"Nothing unpaid.",
		deps.clock.now(),
	);
	// Years later: well past the call-data cutoff.
	const later = new Date(deps.clock.now().getTime() + 3 * 365 * 86_400_000);
	await purgeExpiredPersonalData(deps, later);

	expect(await routine(gone.id)).toMatchObject({
		instruction: EXPIRED,
		readBack: EXPIRED,
		state: "deleted",
	});
	expect(await routine(kept.id)).toMatchObject({
		instruction: "check unpaid invoices and tell me",
		state: "active",
	});
	expect((await run(oldAnswer))?.result).toBe(EXPIRED);
});
