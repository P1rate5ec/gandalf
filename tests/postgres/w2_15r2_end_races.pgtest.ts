// Task 15 round 2, the end of a call raced on real PostgreSQL (two or more server sessions at
// once, which PGlite's single connection cannot show). Run only through `pnpm test:pg`.
//
// EC-14 (security re-review ER-7): a keypad "1" for a heard booking read-back and the end of the
// call, started together with a varying number of macrotasks between them (no timer, no sleep).
// Over ROUNDS rounds: no commit whose commit call was entered after the end began (zero
// "committed after end"); nothing left pending on any ended call; where the booking was not
// committed, exactly one owner task names it. The end's own writes run on other pooled
// connections, so either side may take the call's lock first.
//
// EC-16 (surviving mutation, the end's second settle pass): the end of a call and a booking
// proposed on another server session, started together. A proposal that lands before `ended_at`
// is set but after the end's first settle pass is closed by the second one: over ROUNDS rounds,
// zero proposed actions are left on an ended call, and every accepted proposal has exactly one
// owner task naming it. Removing the second pass leaves some rounds with a pending proposal.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../src/adapters/reply_judge/scripted.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import type { Database } from "../../src/db/client.js";
import { appointments } from "../../src/db/schema.js";
import { createCallSession } from "../../src/receptionist/call_session.js";
import type { CallSessionDeps } from "../../src/receptionist/types.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { propose } from "../../src/services/pending_actions.js";
import { createPublicToolRegistry } from "../../src/tools/public/index.js";
import { START } from "../integration/services/support.js";
import { nextMacrotask } from "../support/until.js";
import { reply } from "../unit/receptionist/confirmation_flow_support.js";
import {
	CALLER,
	collect,
	type Harness,
	loadLexicon,
	MemorySpool,
	played,
	tools,
} from "../unit/receptionist/support.js";
import {
	actionOf,
	actionsOf,
	background,
	book,
	bookedAppointments,
	SCHEDULING_CONFIG,
	SLOT,
	tasksOfCall,
} from "../unit/receptionist/w2_15r_support.js";
import { createScratchPg, type ScratchPg } from "./support.js";

const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const ROUNDS = 60;
/** Macrotasks between starting one side and the other: 0..JITTER-1, cycling. */
const JITTER = 6;
/** A hang (an end that never finishes) fails here, not by the suite's own timeout. */
const RACE_TIMEOUT_MS = 600_000;

let scratch: ScratchPg;
let sessionConn: { db: Database; close(): Promise<void> };
let otherConn: { db: Database; close(): Promise<void> };

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
	sessionConn = scratch.connect("owner", 4);
	otherConn = scratch.connect("owner", 2);
});

afterAll(async () => {
	await scratch?.drop();
});

/**
 * Both tests and all their rounds share one database, so every session and every other-side
 * writer takes its own slot: its own id range and (for a session) its own provider call id.
 * No two of them can ever draw the same id or the same provider call id, however many ids a
 * round uses (fewer than 1,000,000).
 */
let lastSlot = 0;
const freshSlot = (): number => ++lastSlot;

function services(db: Database, slot: number, config: unknown): ServiceDeps {
	return {
		db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(slot * 1_000_000),
		config: parseBusinessConfig(config),
	};
}

/** A session on the real server; a Harness view of it for the shared row readers. */
function pgSession(
	config: unknown,
	steps: ScriptedStep[],
	registry = createPublicToolRegistry(),
): Harness {
	const slot = freshSlot();
	const deps: CallSessionDeps = {
		services: services(sessionConn.db, slot, config),
		llm: new ScriptedLlmClient(steps),
		registry,
		lexicon: loadLexicon(),
		spool: new MemorySpool(),
		monotonic_ms: (() => {
			let tick = 0;
			return () => {
				tick += 5;
				return tick;
			};
		})(),
		llm_timeout_ms: 3_600_000,
		reply_judge: new ScriptedReplyJudge([]),
		reply_judge_timeout_ms: 3_600_000,
	};
	const session = createCallSession(deps, {
		provider: "sim",
		provider_call_id: `w2-15r2-race-${slot}`,
		from_e164: CALLER,
		to_e164: null,
		is_simulated: true,
	});
	return { session, db: sessionConn.db } as unknown as Harness;
}

const naming = async (h: Harness, tool: string) =>
	(await tasksOfCall(h)).filter((t) =>
		new RegExp(`\\b${tool}\\b`).test(`${t.title} ${t.body ?? ""}`),
	);

describe("EC-14 (ER-7) on real PostgreSQL: the keypad 1 raced against the end", () => {
	test(
		`over ${ROUNDS} rounds: zero commits entered after the end began, nothing left pending, one task naming each booking not committed`,
		async () => {
			const afterEnd: number[] = [];
			const pending: number[] = [];
			const untold: number[] = [];
			let committed = 0;
			for (let round = 0; round < ROUNDS; round++) {
				await sessionConn.db.delete(appointments);
				const ended = { now: false, entryAfterEnd: false };
				const registry = createPublicToolRegistry();
				const realCommit = registry.confirmAndCommit.bind(registry);
				registry.confirmAndCommit = (ctx, input) => {
					if (input.source === "dtmf" && ended.now) ended.entryAfterEnd = true;
					return realCommit(ctx, input);
				};
				const h = pgSession(
					SCHEDULING_CONFIG,
					[
						tools({
							id: "s1",
							name: "save_caller_details",
							args: { full_name: "Ana Lima", phone: "416 555 0101" },
						}),
						book("b1", SLOT),
						{ events: say("Great.") },
						{ events: say("Okay.") },
					],
					registry,
				);
				await collect(h.session.greet());
				await played(
					h,
					await collect(
						h.session.handleInput({
							kind: "speech",
							text: "I'm Ana Lima, 416 555 0101.",
						}),
					),
				);
				await played(h, await reply(h, "Yes."));
				const heard = await actionOf(h, "book_appointment");
				if (heard.status !== "proposed" || heard.readBackSpokenAt === null)
					throw new Error(
						`round ${round}: the booking read-back is not pending`,
					);
				const turn = background(
					h.session.handleInput({ kind: "dtmf", digits: "1" }),
				);
				for (let k = 0; k < round % JITTER; k++) await nextMacrotask();
				ended.now = true;
				await h.session.end("caller_hangup");
				await turn.finished;
				const booked = (await bookedAppointments(h)).length;
				if (booked > 0) committed++;
				if (booked > 0 && ended.entryAfterEnd) afterEnd.push(round);
				if ((await actionsOf(h)).some((a) => a.status === "proposed"))
					pending.push(round);
				if (booked === 0 && (await naming(h, "book_appointment")).length !== 1)
					untold.push(round);
			}
			expect(afterEnd, "rounds that committed after the end began").toEqual([]);
			expect(pending, "rounds with an action left pending").toEqual([]);
			expect(untold, "rounds whose lost booking has no single task").toEqual(
				[],
			);
			// Not an assertion of the fix: how often the digit won outright, for the report.
			expect(committed).toBeGreaterThanOrEqual(0);
		},
		RACE_TIMEOUT_MS,
	);
});

describe("EC-16 on real PostgreSQL: the end raced against a proposal on another session", () => {
	test(
		`over ${ROUNDS} rounds: zero proposals left pending on an ended call; each accepted proposal has one task naming it`,
		async () => {
			const pending: number[] = [];
			const untold: number[] = [];
			for (let round = 0; round < ROUNDS; round++) {
				const h = pgSession({ locale: { default_country: "CA" } }, [
					{ events: say("Sure, one moment.") },
				]);
				await collect(h.session.greet());
				await collect(
					h.session.handleInput({
						kind: "speech",
						text: "I'd like a deck estimate next week.",
					}),
				);
				const other = services(otherConn.db, freshSlot(), SCHEDULING_CONFIG);
				const ending = h.session.end("caller_hangup");
				for (let k = 0; k < round % JITTER; k++) await nextMacrotask();
				const accepted = await propose(other, {
					call_id: h.session.callId,
					tool_name: "book_appointment",
					payload: { starts_at: SLOT, purpose: "deck estimate" },
					read_back: "A deck estimate on Monday at 11 AM. Is that right?",
				}).then(
					() => true,
					() => false, // refused: the call had ended
				);
				await ending;
				const left = (await actionsOf(h)).filter(
					(a) => a.status === "proposed",
				);
				if (left.length > 0) pending.push(round);
				if (accepted && (await naming(h, "book_appointment")).length !== 1)
					untold.push(round);
				await otherConn.db
					.delete(appointments)
					.where(eq(appointments.createdByCallId, h.session.callId));
			}
			expect(pending, "rounds with a proposal left pending").toEqual([]);
			expect(
				untold,
				"rounds whose accepted proposal has no single task",
			).toEqual([]);
		},
		RACE_TIMEOUT_MS,
	);
});
