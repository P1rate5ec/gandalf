// Helpers for the task 15 round-3 pins (the final security check's test gaps): a session on the
// embedded database with a spool the test controls (refusing, or holding one append until the
// test lets it land) and the injected timer. Nothing here waits for real time.
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
} from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import type { IoTimer } from "../../../src/receptionist/io_bound.js";
import type {
	CallSessionDeps,
	CallSessionParams,
} from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import {
	CALLER,
	type Harness,
	loadLexicon,
	MemorySpool,
	START,
} from "./support.js";
import { hold } from "./w2_15r2_support.js";

/**
 * A spool the test controls. `ok`: the append lands at once. `fail`: it is refused. `hang`: this
 * one append is held until `release()` and then lands (`landed` settles after it is stored); the
 * mode then becomes `after_hang`. `records` holds only appends that landed.
 */
export class ControlledSpool extends MemorySpool {
	mode: "ok" | "fail" | "hang" = "ok";
	after_hang: "ok" | "fail" = "fail";
	appends = 0;
	held = false;
	landed: Promise<void> = Promise.resolve();
	private gate = hold();

	release(): void {
		this.gate.release();
	}

	override async append(record: SpoolRecord): Promise<void> {
		this.appends++;
		if (this.mode === "fail") throw new Error("simulated spool refusal");
		if (this.mode === "hang") {
			this.mode = this.after_hang;
			this.gate = hold();
			const gate = this.gate;
			const done = hold();
			this.landed = done.wait;
			this.held = true;
			await gate.wait;
			await super.append(record);
			done.release();
			return;
		}
		await super.append(record);
	}
}

/** A session like `openSession`, with the controlled spool and the injected timer. */
export async function openRound3Session(options: {
	spool: ControlledSpool;
	io_timer: IoTimer;
	config?: unknown;
	steps?: ScriptedStep[];
}): Promise<Harness> {
	const database = await createFailingTestDatabase();
	const config = parseBusinessConfig(options.config ?? {});
	const services = {
		db: database.db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config,
	};
	const scripted = new ScriptedLlmClient(options.steps ?? []);
	const judge = new ScriptedReplyJudge([]);
	let tick = 0;
	const deps: CallSessionDeps = {
		services,
		llm: scripted,
		registry: createPublicToolRegistry(),
		lexicon: loadLexicon(),
		spool: options.spool,
		monotonic_ms: () => {
			tick += 5;
			return tick;
		},
		llm_timeout_ms: 3_600_000,
		reply_judge: judge,
		reply_judge_timeout_ms: 3_600_000,
		io_timer: options.io_timer,
	};
	const params: CallSessionParams = {
		provider: "sim",
		provider_call_id: "call-1",
		from_e164: CALLER,
		to_e164: null,
		is_simulated: true,
	};
	return {
		session: createCallSession(deps, params),
		scripted,
		judge,
		services,
		db: database.db,
		outage: database,
		spool: options.spool,
		config,
		another: (extra = {}) => createCallSession(deps, { ...params, ...extra }),
		close: () => database.close(),
	};
}
