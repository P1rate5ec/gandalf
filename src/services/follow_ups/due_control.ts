import { AUTOMATION_FUNCTIONS } from "../../domain/automations/index.js";
import type { ServiceDeps } from "../deps.js";
import { type BoardRow, functionsBoard } from "./board.js";
import { listOutbox, type OutboxRow } from "./console.js";
import { DAY_MS, MINUTE_MS } from "./drafts.js";
import { setSwitch } from "./owner_switches.js";
import { type RunReport, runFollowUps } from "./run.js";
import { must, prepareFunction } from "./scenario_seed.js";
import {
	playScenario,
	type ScenarioOutcome,
	scenarioTakesMs,
} from "./scenarios.js";
import {
	type ComingVisit,
	comingVisits,
	recordFictionalConsent,
} from "./test_drive_consent.js";

/*
 * The test drive's hold on the engine: a clock that can be moved forward, the pass that the
 * loop and the button both run at it, and a try of one function on fictional people. Only
 * src/cli/testdrive_follow_ups.ts builds one, over the test drive's own database, and runs the
 * loop there. Nothing is sent: the engine's one sender is the local outbox.
 */

const MAX_ADVANCE_MINUTES = (400 * DAY_MS) / MINUTE_MS;

export interface DueControl {
	view(): Promise<{
		now: Date;
		ahead_minutes: number;
		functions: readonly BoardRow[];
		outbox: readonly OutboxRow[];
		visits: readonly ComingVisit[];
	}>;
	/** Forward only. Moving it runs nothing; what it made due goes on the loop's next pass. */
	advance(minutes: number): void;
	/** One pass of the engine at this clock, one at a time with everything else here. */
	pass(): Promise<RunReport>;
	/** The same pass, for the page's button. */
	run(): Promise<{ sent: number; awaiting: number }>;
	/** One function on fictional records that end at this clock's now. */
	try(functionNumber: number): Promise<ScenarioOutcome>;
	/** On: with the starter settings and wording, and functions that share its trigger off. */
	turn(functionNumber: number, on: boolean): Promise<void>;
	/** A made-up consent for one coming visit; false when there is no such visit to write about. */
	consent(visitId: string): Promise<boolean>;
}

export function createDueControl(base: ServiceDeps): DueControl {
	let ahead = 0;
	const nowMs = () => base.clock.now().getTime() + ahead;
	const at = (clock: () => number): ServiceDeps => ({
		...base,
		clock: { now: () => new Date(clock()) },
	});
	const deps = at(nowMs);
	/* One thing at a time: two clicks never interleave. */
	let last: Promise<unknown> = Promise.resolve();
	const alone = <T>(work: () => Promise<T>): Promise<T> => {
		const next = last.then(work, work);
		last = next.catch(() => undefined);
		return next;
	};
	const pass = () => alone(() => runFollowUps(deps, { now: deps.clock.now() }));
	return {
		async view() {
			const now = deps.clock.now();
			return {
				now,
				ahead_minutes: Math.round(ahead / MINUTE_MS),
				functions: await functionsBoard(deps, { now }),
				outbox: await listOutbox(deps),
				visits: await comingVisits(deps),
			};
		},
		advance(minutes) {
			if (
				!Number.isInteger(minutes) ||
				minutes < 1 ||
				minutes > MAX_ADVANCE_MINUTES
			)
				throw new RangeError("minutes");
			ahead += minutes * MINUTE_MS;
		},
		pass,
		run: async () => {
			const { totals } = await pass();
			return { sent: totals.sent, awaiting: totals.awaiting_approval };
		},
		try: (functionNumber) =>
			alone(() => {
				let clock = nowMs() - (scenarioTakesMs(functionNumber) ?? 0);
				return playScenario(
					{
						deps: at(() => clock),
						advance: (ms) => {
							clock += ms;
						},
					},
					functionNumber,
				);
			}),
		turn: (functionNumber, on) =>
			alone(async () => {
				if (!AUTOMATION_FUNCTIONS.some((f) => f.number === functionNumber))
					throw new RangeError("function");
				if (on) await prepareFunction(deps, functionNumber);
				else
					await must(
						setSwitch(deps, {
							function_number: functionNumber,
							enabled: false,
						}),
					);
			}),
		consent: (visitId) => alone(() => recordFictionalConsent(deps, visitId)),
	};
}
