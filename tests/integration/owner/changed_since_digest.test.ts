// "Since we last spoke": a digest code builds from rows, carried by the orchestrator's first
// message of a new conversation and still visible after compaction. Counts, kinds and ids only:
// never a name, a number, an address, an email or a caller's or texter's words. Scripted models.
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { LlmMessage, LlmRequest } from "../../../src/adapters/llm/port.js";
import {
	appointments,
	calls,
	callTurns,
	contacts,
	inboundMessages,
	jobSites,
	leads,
	ownerAgentApprovals,
	ownerAgentQuestions,
	ownerAgentRuns,
	ownerAgentTasks,
	tasks,
	unansweredQuestions,
	webInquiries,
} from "../../../src/db/schema.js";
import type { OwnerRunState } from "../../../src/domain/owner_agent/vocabulary.js";
import { withoutClock } from "../../../src/owner/prompts.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { DELETED } from "../../../src/services/retention_markers.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";
import { createRunner, finished, RoleLlm, type Turn } from "./support.js";

/** The module under test does not exist yet: loaded per test so each test fails on its own. */
const load = () => import("../../../src/services/owner_day/changed_since.js");

const NOW = START; // 2030-01-07T15:00Z, 10:00 in Toronto
const SINCE = new Date("2030-01-07T12:00:00.000Z");
const at = (iso: string) => new Date(iso);
const AFTER = (minutes: number) => new Date(SINCE.getTime() + minutes * 60_000);
const BEFORE = (minutes: number) =>
	new Date(SINCE.getTime() - minutes * 60_000);
const LATER = new Date("2030-01-08T15:00:00.000Z");

const u = (n: number) =>
	`c8000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CONTACT = u(1);

/** Every caller-derived field carries one of these; none may reach the digest or a model. */
const NAME = "Marigold Quillfeather";
const PHONE = "+14165550147";
const PHONE_SAID = "416-555-0147";
const PHONE_RAW = "(416) 555-0147";
const ADDRESS = "742 Evergreen Terrace";
const EMAIL = "marigold.q@example.test";
const WORDS = "my basement floods whenever the north drain backs up";
const VISIT_NUMBER = "73915824";
const MARKERS = [
	"Marigold",
	"Quillfeather",
	"555-0147",
	"5550147",
	"555 0147",
	"Evergreen",
	"marigold.q@",
	"north drain",
	"basement floods",
	VISIT_NUMBER,
];
const caller = `${NAME} at ${ADDRESS}, ${PHONE_SAID}, ${EMAIL}: ${WORDS}`;

/** The labels of the digest's lines: `<Label>: <count>`, then anything (ids, simulated, kinds). */
const LABELS = {
	calls: "Calls",
	leads: "New leads",
	tasks: "New open tasks",
	appointments: "Appointments booked",
	approvals: "New approvals waiting",
	questions: "New questions for you",
	unanswered: "Questions the receptionist could not answer",
	texts: "Texts received",
	web: "Web inquiries",
} as const;

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function lineOf(lines: readonly string[], label: string): string | undefined {
	const re = new RegExp(`^${reEscape(label)}: \\d+(?!\\d)`);
	const found = lines.filter((line) => re.test(line));
	expect(found.length, `at most one "${label}" line`).toBeLessThanOrEqual(1);
	return found[0];
}

function figure(lines: readonly string[], label: string): number | undefined {
	const line = lineOf(lines, label);
	if (line === undefined) return undefined;
	return Number(new RegExp(`^${reEscape(label)}: (\\d+)`).exec(line)?.[1]);
}

function expectNoMarker(text: string): void {
	for (const marker of MARKERS) expect(text).not.toContain(marker);
}

/** What the model can read of a request: message texts and tool results. */
function visible(request: LlmRequest): string {
	return request.messages
		.map((m: LlmMessage) => (m.role === "tool" ? m.content : m.text))
		.join("\n");
}

let deps: TestDeps;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

const T_OLD = u(10);
const T_SPOKE = u(11);
const T_STANDING = u(12);
const T_RUNNING = u(13);
const R_STANDING = u(14);

async function ownerTask(
	id: string,
	source: "assistant_page" | "terminal" | "voice" | "schedule",
	state: OwnerRunState,
	created: Date,
	finishedAt: Date | null,
	end: { errorCode?: string; request?: string; stopRequestedAt?: Date } = {},
): Promise<void> {
	await deps.db.insert(ownerAgentTasks).values({
		id,
		conversationId: id,
		source,
		request: end.request ?? "what is on today",
		state,
		runnerId: "an earlier runner",
		heartbeatAt: finishedAt ?? created,
		createdAt: created,
		finishedAt,
		...(state === "done" ? { finalText: "Here is the day." } : {}),
		...(end.errorCode === undefined ? {} : { errorCode: end.errorCode }),
		...(end.stopRequestedAt === undefined
			? {}
			: { stopRequestedAt: end.stopRequestedAt }),
	});
}

/**
 * The owner's last finished conversation started at SINCE and ended five minutes later; since is
 * its start (no gap). A standing task finished later and does not count.
 */
async function seedOwnerTasks(running: boolean): Promise<void> {
	await ownerTask(T_OLD, "voice", "done", BEFORE(245), BEFORE(240));
	await ownerTask(T_SPOKE, "terminal", "done", SINCE, AFTER(5));
	await ownerTask(T_STANDING, "schedule", "done", AFTER(145), AFTER(150));
	if (running)
		await ownerTask(T_RUNNING, "assistant_page", "running", AFTER(160), null);
	await deps.db.insert(ownerAgentRuns).values({
		id: R_STANDING,
		taskId: T_STANDING,
		title: "The assistant",
		brief: "standing brief",
		createdAt: AFTER(145),
	});
}

/** Ids of the rows after SINCE that a tool can look up (contacts and texts are not among them). */
const AFTER_IDS = new Set<string>();

async function seedContact(): Promise<void> {
	await deps.db.insert(contacts).values({
		id: CONTACT,
		fullName: NAME,
		phoneE164: PHONE,
		phoneRaw: PHONE_RAW,
		email: EMAIL,
		notes: caller,
	});
	await deps.db
		.insert(jobSites)
		.values({ contactId: CONTACT, addressText: ADDRESS, notes: caller });
}

type CallSeed = {
	id: string;
	startedAt: Date;
	simulated?: boolean;
	seeded?: boolean;
};
async function seedCalls(rows: CallSeed[]): Promise<void> {
	await deps.db.insert(calls).values(
		rows.map((row) => ({
			id: row.id,
			direction: "inbound",
			provider: "simulator",
			providerCallId: `p-${row.id}`,
			fromE164: PHONE,
			contactId: CONTACT,
			startedAt: row.startedAt,
			endedAt: new Date(row.startedAt.getTime() + 180_000),
			summary: caller,
			isSimulated: row.simulated ?? false,
			isSeeded: row.seeded ?? false,
		})),
	);
	await deps.db.insert(callTurns).values(
		rows.map((row) => ({
			callId: row.id,
			seq: 1,
			role: "caller" as const,
			kind: "speech" as const,
			text: caller,
		})),
	);
}

const leadRow = (id: string, createdAt: Date, isSeeded = false) => ({
	id,
	contactId: CONTACT,
	kind: "construction" as const,
	jobType: `basement for ${NAME}`,
	locationText: ADDRESS,
	timingText: `call ${PHONE_SAID} after 5`,
	budgetText: `email ${EMAIL}`,
	details: WORDS,
	isSeeded,
	createdAt,
});

/**
 * Rows after SINCE (counted) and before it (not):
 * calls 3 real-or-simulated (1 simulated) + 1 seeded; leads 2 + 1 seeded; open tasks 2 (+1 done);
 * appointments booked 1; approvals waiting 1 (+1 expired); questions open 1 (+1 answered);
 * unanswered 2 (+1 dismissed); texts 2; web inquiries 3 (estimate 2, change_request 1).
 */
async function seedWorld(): Promise<void> {
	AFTER_IDS.clear();
	await seedContact();
	await seedOwnerTasks(false);
	const after = (id: string) => {
		AFTER_IDS.add(id);
		return id;
	};
	await seedCalls([
		{ id: after(u(20)), startedAt: AFTER(60) },
		{ id: after(u(21)), startedAt: AFTER(90) },
		{ id: after(u(22)), startedAt: AFTER(120), simulated: true },
		{ id: u(23), startedAt: AFTER(130), seeded: true },
		{ id: u(24), startedAt: BEFORE(120) },
		{ id: u(25), startedAt: at("2030-01-06T20:00:00Z") },
		// The web forms' own call rows, before SINCE, so the web count stands apart.
		{ id: u(26), startedAt: BEFORE(180) },
		{ id: u(27), startedAt: BEFORE(181) },
		{ id: u(28), startedAt: BEFORE(182) },
		{ id: u(29), startedAt: BEFORE(183) },
	]);
	await deps.db
		.insert(leads)
		.values([
			leadRow(after(u(30)), AFTER(61)),
			leadRow(after(u(31)), AFTER(91)),
			leadRow(u(32), AFTER(131), true),
			leadRow(u(33), BEFORE(119)),
		]);
	const taskRow = (
		id: string,
		status: "open" | "in_progress" | "done",
		createdAt: Date,
	) => ({
		id,
		kind: "callback" as const,
		status,
		title: `Call back ${NAME} at ${PHONE_SAID}`,
		body: caller,
		contactId: CONTACT,
		createdAt,
	});
	await deps.db
		.insert(tasks)
		.values([
			taskRow(after(u(40)), "open", AFTER(62)),
			taskRow(after(u(41)), "in_progress", AFTER(92)),
			taskRow(u(42), "done", AFTER(100)),
			taskRow(u(43), "open", BEFORE(118)),
		]);
	await deps.db.insert(appointments).values([
		{
			id: after(u(50)),
			contactId: CONTACT,
			resourceId: "estimator",
			startsAt: LATER,
			endsAt: new Date(LATER.getTime() + 3_600_000),
			purpose: caller,
			visitNumber: VISIT_NUMBER,
			createdAt: AFTER(65),
		},
		{
			id: u(51),
			contactId: CONTACT,
			resourceId: "estimator",
			startsAt: new Date(LATER.getTime() + 86_400_000),
			endsAt: new Date(LATER.getTime() + 86_400_000 + 3_600_000),
			purpose: caller,
			createdAt: BEFORE(115),
		},
	]);
	const approval = (
		id: string,
		call: string,
		createdAt: Date,
		expiresAt: Date,
	) => ({
		id,
		taskId: T_STANDING,
		runId: R_STANDING,
		toolCallId: call,
		action: "send_message",
		payloadText: JSON.stringify({ to: PHONE, text: caller }),
		payloadHash: "0123456789abcdef",
		payloadSha256: "ab".repeat(32),
		summary: `Text ${NAME} at ${PHONE}`,
		requestedById: "orchestrator",
		state: "open",
		createdAt,
		expiresAt,
	});
	await deps.db
		.insert(ownerAgentApprovals)
		.values([
			approval(after(u(60)), "a1", AFTER(60), LATER),
			approval(u(61), "a2", AFTER(70), AFTER(120)),
			approval(u(62), "a3", BEFORE(120), LATER),
		]);
	const question = (
		id: string,
		call: string,
		state: "open" | "answered",
		createdAt: Date,
	) => ({
		id,
		taskId: T_STANDING,
		runId: R_STANDING,
		toolCallId: call,
		question: `Should I call ${NAME} back at ${ADDRESS}?`,
		state,
		...(state === "answered"
			? { answer: "yes", answeredVia: "inspection_ui", answeredAt: AFTER(80) }
			: {}),
		createdAt,
	});
	await deps.db
		.insert(ownerAgentQuestions)
		.values([
			question(after(u(70)), "q1", "open", AFTER(60)),
			question(u(71), "q2", "answered", AFTER(65)),
			question(u(72), "q3", "open", BEFORE(120)),
		]);
	const unanswered = (
		id: string,
		key: string,
		state: "open" | "dismissed",
		firstAt: Date,
	) => ({
		id,
		kind: "service",
		dedupeKey: key,
		label: `${WORDS} at ${ADDRESS}`,
		state,
		firstAt,
		lastAt: firstAt,
	});
	await deps.db
		.insert(unansweredQuestions)
		.values([
			unanswered(after(u(80)), "k1", "open", AFTER(60)),
			unanswered(after(u(81)), "k2", "open", AFTER(120)),
			unanswered(u(82), "k3", "dismissed", AFTER(100)),
			unanswered(u(83), "k4", "open", BEFORE(120)),
		]);
	const text = (id: string, receivedAt: Date) => ({
		id,
		channel: "sms",
		provider: "simulator",
		providerMessageId: `m-${id}`,
		fromAddress: PHONE,
		fromNormal: PHONE,
		contactId: CONTACT,
		body: caller,
		classification: "other",
		receivedAt,
	});
	await deps.db
		.insert(inboundMessages)
		.values([
			text(u(90), AFTER(60)),
			text(u(91), AFTER(120)),
			text(u(92), BEFORE(120)),
		]);
	const web = (id: string, call: string, kind: string, receivedAt: Date) => ({
		id,
		kind,
		callId: call,
		contactId: CONTACT,
		receivedAt,
	});
	await deps.db
		.insert(webInquiries)
		.values([
			web(after(u(95)), u(26), "estimate", AFTER(60)),
			web(after(u(96)), u(27), "estimate", AFTER(100)),
			web(after(u(97)), u(28), "change_request", AFTER(110)),
			web(u(98), u(29), "estimate", BEFORE(120)),
		]);
}

const EXPECTED: Record<keyof typeof LABELS, number> = {
	calls: 3,
	leads: 2,
	tasks: 2,
	appointments: 1,
	approvals: 1,
	questions: 1,
	unanswered: 2,
	texts: 2,
	web: 3,
};

const isLabelled = (line: string) =>
	Object.values(LABELS).some((label) =>
		new RegExp(`^${reEscape(label)}: \\d+(?!\\d)`).test(line),
	);

test("counts only what happened after the since point, one labelled line each", async () => {
	await seedWorld();
	const { buildChangedSince } = await load();
	const digest = await buildChangedSince(deps, SINCE, NOW);
	expect(digest.since).toBe(SINCE.toISOString());
	for (const [key, label] of Object.entries(LABELS))
		expect(figure(digest.lines, label), label).toBe(
			EXPECTED[key as keyof typeof LABELS],
		);
	// Only labelled figure lines; nothing "nothing new" when something is.
	expect(digest.lines).toHaveLength(Object.keys(LABELS).length);
	for (const line of digest.lines) expect(isLabelled(line), line).toBe(true);
	expect(digest.lines.join("\n")).not.toMatch(/nothing new/i);
	// Web inquiries by kind.
	const webLine = lineOf(digest.lines, LABELS.web) ?? "";
	expect(webLine).toMatch(/estimate 2\b/);
	expect(webLine).toMatch(/change[_ ]request 1\b/);
});

test("no name, number, address, email, visit number or caller's or texter's words in the lines", async () => {
	await seedWorld();
	const { buildChangedSince } = await load();
	const digest = await buildChangedSince(deps, SINCE, NOW);
	expect(digest.lines.length).toBeGreaterThan(0);
	expectNoMarker(JSON.stringify(digest));
});

test("ids a tool can look up, at most five per line, never a contact's or a text's", async () => {
	await seedWorld();
	const extra = [u(34), u(35), u(36), u(37), u(38)];
	await deps.db
		.insert(leads)
		.values(extra.map((id, i) => leadRow(id, AFTER(140 + i))));
	for (const id of extra) AFTER_IDS.add(id);
	const leadIds = new Set([u(30), u(31), ...extra]);
	const { buildChangedSince } = await load();
	const digest = await buildChangedSince(deps, SINCE, NOW);
	expect(figure(digest.lines, LABELS.leads)).toBe(7);
	for (const line of digest.lines) {
		const ids = line.match(UUID) ?? [];
		expect(ids.length, line).toBeLessThanOrEqual(5);
		for (const id of ids)
			expect(AFTER_IDS.has(id), `${id} in ${line}`).toBe(true);
	}
	const leadLineIds = (lineOf(digest.lines, LABELS.leads) ?? "").match(UUID);
	expect(leadLineIds?.length ?? 0).toBeGreaterThanOrEqual(1);
	expect(leadLineIds?.length ?? 0).toBeLessThanOrEqual(5);
	for (const id of leadLineIds ?? []) expect(leadIds.has(id)).toBe(true);
});

test("seeded rows are left out and simulated calls are counted and said, as in the briefing", async () => {
	await seedContact();
	await seedCalls([
		{ id: u(20), startedAt: AFTER(60), seeded: true },
		{ id: u(21), startedAt: AFTER(90), simulated: true },
	]);
	await deps.db.insert(leads).values([leadRow(u(30), AFTER(61), true)]);
	const { buildChangedSince } = await load();
	const digest = await buildChangedSince(deps, SINCE, NOW);
	expect(figure(digest.lines, LABELS.calls)).toBe(1);
	expect(lineOf(digest.lines, LABELS.calls)).toMatch(/\b1 simulated\b/);
	expect(lineOf(digest.lines, LABELS.leads)).toBeUndefined();
	expect(digest.lines).toHaveLength(1);
});

test("zero counts are left out; nothing at all is one 'Nothing new' line", async () => {
	await seedContact();
	await seedCalls([{ id: u(20), startedAt: AFTER(60) }]);
	const { buildChangedSince } = await load();
	const one = await buildChangedSince(deps, SINCE, NOW);
	expect(one.lines).toHaveLength(1);
	expect(figure(one.lines, LABELS.calls)).toBe(1);
	expect(one.lines[0]).not.toMatch(/simulated/);
	const quiet = await buildChangedSince(deps, AFTER(100), NOW);
	expect(quiet.since).toBe(AFTER(100).toISOString());
	expect(quiet.lines).toHaveLength(1);
	expect(quiet.lines[0]).toMatch(/^Nothing new/i);
	expect(quiet.lines[0]).not.toMatch(/\d/);
});

test("the first conversation is one fixed line, with no counts", async () => {
	await seedWorld();
	const { buildChangedSince } = await load();
	const first = await buildChangedSince(deps, null, NOW);
	expect(first.since).toBeNull();
	expect(first.lines).toHaveLength(1);
	expect(first.lines[0]).toMatch(/first/i);
	expect(first.lines[0]).not.toMatch(/\d/);
	const empty = await createTestDeps(SCHEDULING_CONFIG);
	try {
		expect(await buildChangedSince(empty, null, NOW)).toEqual(first);
	} finally {
		await empty.close();
	}
});

test("lastSpokeAt: the owner's latest finished task, not a standing one, not a running one", async () => {
	const { lastSpokeAt } = await load();
	expect(await lastSpokeAt(deps)).toBeNull();
	await ownerTask(u(15), "schedule", "done", BEFORE(30), BEFORE(20));
	expect(await lastSpokeAt(deps)).toBeNull();
	await seedOwnerTasks(true);
	expect((await lastSpokeAt(deps))?.toISOString()).toBe(SINCE.toISOString());
});

test("UTC inside: the window is instants, not business days; no clock time in the lines", async () => {
	await seedContact();
	// 2030-01-07T04:00Z is 23:00 on 6 January in Toronto: a business-day window would differ.
	const since = at("2030-01-07T04:00:00.000Z");
	await seedCalls([
		{ id: u(20), startedAt: at("2030-01-07T03:30:00Z") },
		{ id: u(21), startedAt: at("2030-01-07T04:30:00Z") },
		{ id: u(22), startedAt: at("2030-01-07T05:30:00Z") },
	]);
	const { buildChangedSince } = await load();
	const digest = await buildChangedSince(deps, since, NOW);
	expect(digest.since).toBe(since.toISOString());
	expect(figure(digest.lines, LABELS.calls)).toBe(2);
	const text = digest.lines.join("\n").replace(UUID, "");
	expect(text).not.toMatch(/\b\d{1,2}:\d{2}\b/);
	expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
});

const REQUEST = "Plan my afternoon please.";

test("the orchestrator's first message carries the digest before the owner's words; the system prompt does not", async () => {
	await seedWorld();
	const { buildChangedSince, lastSpokeAt } = await load();
	const since = await lastSpokeAt(deps);
	const expected = await buildChangedSince(deps, since, deps.clock.now());
	expect(expected.lines).toHaveLength(Object.keys(LABELS).length);
	const llm = new RoleLlm({ orchestrator: ["Done."] });
	runner = createRunner(deps, llm);
	const submitted = await runner.submit(REQUEST, "terminal");
	if (!submitted.ok) throw new Error("not submitted");
	await finished(deps, submitted.task_id);
	const [first] = llm.of("orchestrator");
	if (first === undefined) throw new Error("no orchestrator request");
	const opening = first.messages[0];
	expect(opening?.role).toBe("user");
	const text = opening?.role === "user" ? opening.text : "";
	const asked = text.indexOf(REQUEST);
	expect(asked).toBeGreaterThanOrEqual(0);
	for (const line of expected.lines) {
		const where = text.indexOf(line);
		expect(where, line).toBeGreaterThanOrEqual(0);
		expect(where, line).toBeLessThan(asked);
		expect(first.system).not.toContain(line);
	}
	expect(first.system).not.toMatch(/Calls: \d/);
	expectNoMarker(JSON.stringify(llm.requests));
});

test("a second conversation gets its own digest, and the system prompt stays byte-identical", async () => {
	const { buildChangedSince, lastSpokeAt } = await load();
	const firstTime = await buildChangedSince(deps, null, deps.clock.now());
	expect(firstTime.lines).toHaveLength(1);
	const llm = new RoleLlm({ orchestrator: ["Done."] });
	runner = createRunner(deps, llm);
	const one = await runner.submit(REQUEST, "terminal");
	if (!one.ok) throw new Error("not submitted");
	await finished(deps, one.task_id);
	expect((await lastSpokeAt(deps))?.toISOString()).toBe(START.toISOString());
	// Something happens, then the owner speaks again in a new conversation.
	await seedContact();
	await seedCalls([
		{ id: u(20), startedAt: new Date(START.getTime() + 1_800_000) },
	]);
	deps.clock.advance(3_600_000);
	const second = await buildChangedSince(deps, START, deps.clock.now());
	expect(figure(second.lines, LABELS.calls)).toBe(1);
	const two = await runner.submit("And now?", "voice");
	if (!two.ok) throw new Error("not submitted");
	await finished(deps, two.task_id);
	const [a, b] = llm.of("orchestrator");
	if (a === undefined || b === undefined) throw new Error("two requests");
	const openingOf = (request: LlmRequest) =>
		request.messages[0]?.role === "user" ? request.messages[0].text : "";
	for (const line of firstTime.lines) expect(openingOf(a)).toContain(line);
	for (const line of second.lines) expect(openingOf(b)).toContain(line);
	expect(b.system).toBe(a.system);
	for (const line of [...firstTime.lines, ...second.lines]) {
		expect(a.system).not.toContain(line);
		expect(b.system).not.toContain(line);
	}
});

test("after a forced compaction the digest is still visible to the model", async () => {
	await seedWorld();
	const { buildChangedSince, lastSpokeAt } = await load();
	const expected = await buildChangedSince(
		deps,
		await lastSpokeAt(deps),
		deps.clock.now(),
	);
	expect(expected.lines).toHaveLength(Object.keys(LABELS).length);
	const long: Turn = {
		text: "thinking ".repeat(500),
		calls: [{ name: "list_specialists" }],
	};
	let n = 0;
	const llm = new RoleLlm({
		orchestrator: [() => (++n < 6 ? long : "Done.")],
		summary: ["Earlier work: the assistant listed the specialists."],
	});
	runner = createRunner(deps, llm, { budgets: { context_tokens: 2000 } });
	const submitted = await runner.submit(REQUEST, "terminal");
	if (!submitted.ok) throw new Error("not submitted");
	await finished(deps, submitted.task_id);
	const firstSummary = llm.requests.findIndex((request) =>
		/<role>summary<\/role>/.test(request.system),
	);
	expect(firstSummary, "a compaction summarised").toBeGreaterThanOrEqual(0);
	const afterwards = llm.requests
		.slice(firstSummary + 1)
		.filter((request) => /<role>orchestrator<\/role>/.test(request.system));
	expect(afterwards.length).toBeGreaterThan(0);
	for (const request of afterwards)
		for (const line of expected.lines)
			expect(visible(request), line).toContain(line);
	expectNoMarker(JSON.stringify(llm.requests));
});

// Fix round 1 (the lead's rulings).

test("since is the START of the owner's last finished conversation: what happened while it ran is reported", async () => {
	await seedContact();
	await ownerTask(T_SPOKE, "terminal", "done", SINCE, AFTER(30));
	await seedCalls([
		{ id: u(20), startedAt: AFTER(10) }, // while the last conversation ran
		{ id: u(21), startedAt: BEFORE(5) }, // before it started
	]);
	await deps.db.insert(leads).values([leadRow(u(30), AFTER(15))]);
	const { buildChangedSince, lastSpokeAt } = await load();
	const since = await lastSpokeAt(deps);
	expect(since?.toISOString()).toBe(SINCE.toISOString());
	const digest = await buildChangedSince(deps, since, NOW);
	expect(figure(digest.lines, LABELS.calls)).toBe(1);
	expect(figure(digest.lines, LABELS.leads)).toBe(1);
});

test("only a conversation the owner finished (state done) moves since: failed, over budget, stopped and erased do not", async () => {
	await seedOwnerTasks(false);
	const { lastSpokeAt } = await load();
	await ownerTask(u(16), "voice", "failed", AFTER(20), AFTER(25), {
		errorCode: "internal",
	});
	await ownerTask(
		u(17),
		"assistant_page",
		"over_budget",
		AFTER(30),
		AFTER(35),
		{
			errorCode: "over_budget",
		},
	);
	await ownerTask(u(18), "terminal", "stopped", AFTER(40), AFTER(45), {
		errorCode: "stopped",
		stopRequestedAt: AFTER(44),
	});
	// What the contact erase leaves (retention_owner_agent.ts): stopped, blanked, no error code.
	await ownerTask(u(19), "terminal", "stopped", AFTER(50), AFTER(55), {
		request: DELETED,
		stopRequestedAt: AFTER(55),
	});
	expect((await lastSpokeAt(deps))?.toISOString()).toBe(SINCE.toISOString());
	await ownerTask(u(9), "voice", "done", AFTER(60), AFTER(65));
	expect((await lastSpokeAt(deps))?.toISOString()).toBe(
		AFTER(60).toISOString(),
	);
});

test("fail closed: a count that cannot be read gives one 'unavailable' line and the request still runs to its end", async () => {
	await seedWorld();
	// A real failure of one count's query: its table is gone.
	await deps.db.execute(
		sql`alter table web_inquiries rename to web_inquiries_unreadable`,
	);
	const llm = new RoleLlm({ orchestrator: ["Done."] });
	runner = createRunner(deps, llm);
	const submitted = await runner.submit(REQUEST, "terminal");
	if (!submitted.ok) throw new Error("not submitted");
	const task = await finished(deps, submitted.task_id);
	expect(task.state).toBe("done");
	expect(task.final_text).toBe("Done.");
	const [first] = llm.of("orchestrator");
	if (first === undefined) throw new Error("no orchestrator request");
	const opening = first.messages[0];
	const text = withoutClock(opening?.role === "user" ? opening.text : "");
	expect(text).toContain(REQUEST);
	const lines = text.split("\n");
	const unavailable = lines.filter((line) => /unavailable/i.test(line));
	expect(unavailable).toHaveLength(1);
	expect(unavailable[0]).not.toMatch(/\d/);
	// No partial figures beside it, and none of the other fixed lines.
	for (const label of Object.values(LABELS))
		expect(text).not.toMatch(new RegExp(`${reEscape(label)}: \\d`));
	expect(text).not.toMatch(/nothing new/i);
	expect(first.system).not.toMatch(/unavailable/i);
	expectNoMarker(JSON.stringify(llm.requests));
});
