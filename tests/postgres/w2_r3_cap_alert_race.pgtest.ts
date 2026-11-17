import { asc } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { ScriptedLlmClient } from "../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../src/adapters/reply_judge/scripted.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import type { Database } from "../../src/db/client.js";
import { tasks } from "../../src/db/schema.js";
import { createCallSession } from "../../src/receptionist/call_session.js";
import { LINES } from "../../src/receptionist/lines.js";
import type { CallSession } from "../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../src/tools/public/index.js";
import { START } from "../integration/services/support.js";
import {
	collect,
	loadLexicon,
	MemorySpool,
	said,
} from "../unit/receptionist/support.js";
import {
	loadOwnerAlerts,
	withOwnerAlerts,
} from "../unit/receptionist/w2_r3c_owner_alerts_support.js";
import { createScratchPg, type ScratchPg } from "./support.js";

// D-030 CAP-4 on a real server: N calls that trip the same cap at once, each on its own server
// session, still give the owner exactly one task. PGlite runs one statement at a time, so only
// here can two sessions read "no alert yet" at the same moment (read committed). Run only
// through `pnpm test:pg`.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;
const N = 8;

let scratch: ScratchPg;

beforeAll(async () => {
	scratch = await createScratchPg(ADMIN);
});

afterAll(async () => {
	await scratch?.drop();
});

test("CAP-4 on PostgreSQL: N concurrent calls tripping the withheld bucket in one window give exactly one owner task", async () => {
	const config = parseBusinessConfig({
		limits: { max_withheld_calls_per_day: 2, max_calls_per_day: 50 },
	});
	const clock = new ManualClock(START);
	const ids = new SequentialIdGenerator();
	const lexicon = loadLexicon();
	const connections = Array.from({ length: N + 1 }, () =>
		scratch.connect("owner", 1),
	);
	// Round 3: end() no longer waits for the owner alert; these sessions share the drain seam.
	const alerts = (await loadOwnerAlerts())?.createOwnerAlerts();
	let n = 0;
	const callOn = (db: Database): CallSession => {
		n += 1;
		return createCallSession(
			withOwnerAlerts(
				{
					services: { db, clock, ids, config },
					llm: new ScriptedLlmClient([]),
					registry: createPublicToolRegistry(),
					lexicon,
					spool: new MemorySpool(),
					monotonic_ms: () => 0,
					llm_timeout_ms: 2_000,
					reply_judge: new ScriptedReplyJudge([]),
					reply_judge_timeout_ms: 1_500,
				},
				alerts,
			),
			{
				provider: "sim",
				provider_call_id: `pg-cap-${n}`,
				from_e164: null,
				to_e164: null,
				is_simulated: false,
			},
		);
	};
	const greet = async (db: Database): Promise<string[]> => {
		const session = callOn(db);
		const lines = said(await collect(session.greet()));
		await session.end("caller_hangup");
		return lines;
	};
	try {
		const [first, ...rest] = connections;
		if (first === undefined) throw new Error("no connection");
		// Fill the withheld bucket (2) with two model-path calls.
		for (let i = 0; i < 2; i++)
			expect((await greet(first.db)).at(-1)).toBe(LINES.open_question);
		expect(await first.db.select().from(tasks)).toEqual([]);
		// N calls on N server sessions, all over the cap, all at once.
		const greetings = await Promise.all(rest.map((c) => greet(c.db)));
		await alerts?.drain(); // round 3
		for (const lines of greetings) {
			expect(lines).toContain(LINES.spend_cap_intro);
			expect(lines).not.toContain(LINES.open_question);
		}
		const rows = await first.db
			.select()
			.from(tasks)
			.orderBy(asc(tasks.createdAt));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.title).toMatch(/\bwithheld\b/i);
	} finally {
		for (const c of connections) await c.close();
	}
});
