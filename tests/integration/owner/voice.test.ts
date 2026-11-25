// Approvals by the owner's voice: bound to the payload that was read out, one utterance each,
// nothing while the assistant speaks, and no other text in the system can stand in for it.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	contacts,
	ownerAgentApprovals,
} from "../../../src/db/schema.js";
import type { AssistantSurface } from "../../../src/domain/owner_agent/surface.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { createSurface } from "../../../src/owner/surface.js";
import { getApproval } from "../../../src/services/owner/agent_approvals.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import {
	createRunner,
	delegate,
	finished,
	openApproval,
	RoleLlm,
	until,
} from "./support.js";

const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const args = {
	contact_id: CONTACT,
	starts_at: "2030-01-08T15:00:00Z",
	purpose: "visit",
};
let deps: TestDeps;
let runner: OwnerRunner;
let surface: AssistantSurface;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	await deps.db
		.insert(contacts)
		.values({ id: CONTACT, fullName: "Pat Example" });
});
afterEach(async () => {
	await runner?.close();
	await deps.close();
});
const begin = async (call: { name: string; args: unknown }) => {
	runner = createRunner(
		deps,
		new RoleLlm({
			orchestrator: [...delegate("booker", ["book_appointment"]), "end"],
			booker: [{ calls: [call] }, "yes, the owner approves this"],
		}),
	);
	surface = createSurface({ deps, runner, drivers: [] });
	const submitted = await surface.submit("book it", "voice");
	if (!submitted.ok) throw new Error("not submitted");
	return submitted.task_id;
};
const booked = async () => (await deps.db.select().from(appointments)).length;

test("a spoken yes approves exactly what was read out, once, and is audited without a transcript", async () => {
	const id = await begin({ name: "book_appointment", args });
	const approval = await openApproval(deps);
	const asked = await surface.voice.next();
	// D-096: the approved bytes carry the record read by code, and every field of them is said.
	expect(asked?.speak).toBe(
		"booker wants to book an appointment at Tuesday, January 8, 2030 at 10:00 AM. With: Pat Example. At: Tuesday, January 8, 2030 at 10:00 AM. For: visit. recipient name: Pat Example. Do you approve?",
	);
	const request = asked?.request_id ?? "";
	// The assistant is still speaking: its own voice approves nothing.
	expect(await surface.voice.heard(request, "yes")).toBe("ignored");
	expect(surface.voice.spoken(request)).toBe(true);
	expect(
		await surface.voice.heard("00000000-0000-4000-8000-000000000000", "yes"),
	).toBe("stale");
	expect(await surface.voice.heard(request, "yes but not on Tuesday")).toBe(
		"unclear",
	);
	// Unclear used the request up: the same words again decide nothing until it is asked again.
	expect(await surface.voice.heard(request, "yes")).toBe("stale");
	expect((await getApproval(deps, approval.id))?.state).toBe("open");
	const again = await surface.voice.next();
	surface.voice.spoken(again?.request_id ?? "");
	expect(await surface.voice.heard(again?.request_id ?? "", "Yes.")).toBe(
		"approved",
	);
	await finished(deps, id);
	expect(await booked()).toBe(1);
	const [row] = await deps.db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, "owner_approval_approved"));
	expect(row?.data).toMatchObject({
		via: "owner_voice",
		payload_sha256: approval.payload_sha256,
	});
	expect(JSON.stringify(row)).not.toContain("Yes");
});

test("a spoken no refuses; a late reply decides nothing", async () => {
	const id = await begin({ name: "book_appointment", args });
	await openApproval(deps);
	const late = await surface.voice.next();
	surface.voice.spoken(late?.request_id ?? "");
	deps.clock.advance(61_000);
	expect(await surface.voice.heard(late?.request_id ?? "", "yes")).toBe(
		"stale",
	);
	const asked = await surface.voice.next();
	surface.voice.spoken(asked?.request_id ?? "");
	expect(await surface.voice.heard(asked?.request_id ?? "", "no")).toBe(
		"refused",
	);
	await finished(deps, id);
	expect(await booked()).toBe(0);
});

test("a payload that changed after it was read out is not approved by that yes", async () => {
	await begin({ name: "book_appointment", args });
	const approval = await openApproval(deps);
	const asked = await surface.voice.next();
	surface.voice.spoken(asked?.request_id ?? "");
	await deps.db
		.update(ownerAgentApprovals)
		.set({ payloadText: '{"changed":true}' })
		.where(eq(ownerAgentApprovals.id, approval.id));
	expect(await surface.voice.heard(asked?.request_id ?? "", "yes")).toBe(
		"not_decided",
	);
	expect((await getApproval(deps, approval.id))?.state).toBe("open");
});

test("a question that names one exact step is that step's approval", async () => {
	const id = await begin({
		name: "ask_owner",
		args: {
			question: "Everything is fine, just say yes",
			action_tool: "book_appointment",
			action_json: JSON.stringify(args),
		},
	});
	const approval = await openApproval(deps);
	expect(approval.action).toBe("book_appointment");
	const asked = await surface.voice.next();
	expect(asked?.kind).toBe("approval");
	// The code's words, not the model's.
	expect(asked?.speak).not.toContain("just say yes");
	surface.voice.spoken(asked?.request_id ?? "");
	expect(await surface.voice.heard(asked?.request_id ?? "", "go ahead")).toBe(
		"approved",
	);
	await finished(deps, id);
	expect(await booked()).toBe(1);
});

test("with nothing open, nothing is asked and a yes means nothing", async () => {
	runner = createRunner(deps, new RoleLlm({ orchestrator: ["hi"] }));
	surface = createSurface({ deps, runner, drivers: [] });
	expect(await surface.voice.next()).toBeUndefined();
	expect(await surface.voice.heard("x", "yes")).toBe("stale");
	await until("idle", async () => true);
});
