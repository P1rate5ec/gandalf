// The owner agent's record holds customer data: it expires by age and goes with its contact.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	ownerAgentEvents,
	ownerAgentQuestions,
	ownerAgentSpecialists,
} from "../../../src/db/schema.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import {
	listApprovals,
	proposeApproval,
} from "../../../src/services/owner/agent_approvals.js";
import { askOwner } from "../../../src/services/owner/agent_questions.js";
import {
	appendStep,
	createRun,
	currentSession,
	listRuns,
	listSessions,
	listSteps,
	openNextSession,
	saveSession,
	setRunState,
} from "../../../src/services/owner/agent_runs.js";
import { createSpecialist } from "../../../src/services/owner/agent_specialists.js";
import {
	createTask,
	getTask,
	setTaskState,
} from "../../../src/services/owner/agent_tasks.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(() => deps.close());

const CONTACT = "00000000-0000-4000-8000-0000000000c1";
async function taskAbout(contact: string): Promise<string> {
	const id = await createTask(deps, {
		request: "call Pat Example back",
		source: "terminal",
		runner_id: "r1",
	});
	const { run } = await createRun(deps, {
		task_id: id,
		title: "The assistant",
		brief: "call Pat Example back",
		messages: [{ role: "user", text: "call Pat Example back" }],
	});
	await appendStep(deps, run, {
		kind: "tool_result",
		tool_name: "search_contacts",
		text: "Pat Example",
		args: { query: "Pat Example" },
		result: { contacts: [{ id: contact, name: "Pat Example" }] },
	});
	await proposeApproval(deps, {
		task_id: id,
		run_id: run.id,
		tool_call_id: "c",
		action: "book_appointment",
		payload_text: canonicalJson({
			contact_id: contact,
			purpose: "Pat Example",
		}),
		summary: "book for Pat Example",
	});
	return id;
}
const stored = async (id: string) =>
	JSON.stringify([
		await getTask(deps, id),
		await listSteps(deps, id),
		await listApprovals(deps, id),
		await listRuns(deps, id),
		...(await Promise.all(
			(await listRuns(deps, id)).map((run) => listSessions(deps, run.id)),
		)),
	]);

describe("retention of the owner agent's record", () => {
	test("erasing a contact blanks every task that read or named that contact, and no other", async () => {
		await deps.db
			.insert(contacts)
			.values({ id: CONTACT, fullName: "Pat Example" });
		const mine = await taskAbout(CONTACT);
		const other = await taskAbout("00000000-0000-4000-8000-0000000000c2");
		expect((await deleteContactData(deps, CONTACT, "admin")).ok).toBe(true);
		expect(await stored(mine)).not.toContain("Pat Example");
		expect(await stored(other)).toContain("Pat Example");
	});

	test("an agent still at work when its contact is erased writes nothing back", async () => {
		await deps.db
			.insert(contacts)
			.values({ id: CONTACT, fullName: "Pat Example" });
		const id = await taskAbout(CONTACT);
		const [run] = await listRuns(deps, id);
		const session = run && (await currentSession(deps, run.id));
		if (run === undefined || session === undefined) throw new Error("no run");
		await deleteContactData(deps, CONTACT, "admin");
		const text = "Pat Example";
		// Everything the loop may still be about to store.
		const late = [
			() => saveSession(deps, session.id, [{ role: "user", text }]),
			() => appendStep(deps, run, { kind: "tool_result", text }),
			() => setRunState(deps, run.id, "done", { result_text: text }),
			() => setTaskState(deps, id, "done", { final_text: text }),
			() => openNextSession(deps, session, text, [{ role: "user", text }]),
			() =>
				createRun(deps, {
					task_id: id,
					title: "t",
					brief: text,
					messages: [],
					parent: { run_id: run.id, tool_call_id: "late", index: 0 },
				}),
			() =>
				askOwner(deps, {
					task_id: id,
					run_id: run.id,
					tool_call_id: "late",
					question: text,
					wait: false,
				}),
			() =>
				proposeApproval(deps, {
					task_id: id,
					run_id: run.id,
					tool_call_id: "late",
					action: "book_appointment",
					payload_text: text,
					summary: text,
				}),
			() =>
				createSpecialist(
					deps,
					{ name: "late", purpose: text, instructions: text, tools: [] },
					id,
				),
		];
		for (const write of late) await write().catch(() => undefined);
		expect(await stored(id)).not.toContain(text);
		expect(
			JSON.stringify([
				await deps.db.select().from(ownerAgentEvents),
				await deps.db.select().from(ownerAgentQuestions),
				await deps.db.select().from(ownerAgentSpecialists),
			]),
		).not.toContain(text);
	});

	test("the age purge blanks finished tasks past transcript_days and keeps recent or live ones", async () => {
		const old = await taskAbout(CONTACT);
		await setTaskState(deps, old, "done", {
			final_text: "Pat Example was called",
		});
		const live = await taskAbout(CONTACT);
		deps.clock.advance(
			(deps.config.retention.transcript_days + 1) * 86_400_000,
		);
		const recent = await taskAbout(CONTACT);
		await setTaskState(deps, recent, "done", { final_text: "Pat Example" });
		await purgeExpiredPersonalData(deps, deps.clock.now());
		expect(await stored(old)).not.toContain("Pat Example");
		expect(await stored(live)).toContain("Pat Example");
		expect(await stored(recent)).toContain("Pat Example");
	});
});
