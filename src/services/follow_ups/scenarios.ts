import { desc, eq } from "drizzle-orm";
import {
	appointments,
	contacts,
	followUpOutbox,
	followUpQueue,
	followUpTaskKeys,
} from "../../db/schema.js";
import { AUTOMATION_FUNCTIONS } from "../../domain/automations/index.js";
import {
	localDate,
	wordsForInstant,
} from "../../domain/automations/run/local_days.js";
import {
	CAMPAIGN_TRIGGERS,
	type CampaignTrigger,
	NOT_RUNNABLE,
} from "../../domain/automations/run/runnable.js";
import { DAY_MS, MINUTE_MS } from "./drafts.js";
import { recordInboundMessage } from "./inbound_messages.js";
import {
	addAnnouncement,
	approveCampaignRun,
	prepareCampaignRun,
} from "./owner_campaigns.js";
import {
	addJobEvent,
	createJob,
	markNoShow,
	recordEstimateSent,
	recordProductQuoteSent,
	setAppointmentType,
} from "./owner_jobs.js";
import {
	activateOfferPolicy,
	approveSend,
	createOfferPolicy,
} from "./owner_offers.js";
import { setSetting } from "./owner_switches.js";
import { previewFollowUps } from "./preview.js";
import { runFollowUps } from "./run.js";
import {
	addCall,
	addCompletedJob,
	addLead,
	addPerson,
	addRequest,
	addVisit,
	must,
	prepareFunction,
	type ScenarioWorld,
	triggersOf,
} from "./scenario_seed.js";

/*
 * One FICTIONAL scenario per function: the records it needs, the time that has to pass, the
 * owner's approvals, then the engine as it is. What comes out is a row in the local outbox
 * (SIMULATED, NOT SENT), an owner task (14), or the reason nothing did.
 */

const HOUR = 60 * MINUTE_MS;

interface Scenario {
	/** How far the clock moves in it, so a world can start that long ago and end at now. */
	readonly takes_ms: number;
	play(world: ScenarioWorld): Promise<void>;
}

const run = (world: ScenarioWorld) =>
	runFollowUps(world.deps, { now: world.deps.clock.now() });

async function campaignRun(
	world: ScenarioWorld,
	trigger_id: CampaignTrigger,
	announcement_id?: string,
): Promise<void> {
	const prepared = await must(
		prepareCampaignRun(world.deps, {
			trigger_id,
			...(announcement_id === undefined ? {} : { announcement_id }),
		}),
	);
	await must(approveCampaignRun(world.deps, { run_id: prepared.run_id }));
	await run(world);
}

async function activePolicy(
	world: ScenarioWorld,
	kind: "referral_reward" | "repeat_customer",
): Promise<void> {
	const policy = await must(
		createOfferPolicy(world.deps, {
			kind,
			amount_minor: 2500,
			currency: "CAD",
		}),
	);
	await must(activateOfferPolicy(world.deps, { policy_id: policy.policy_id }));
}

/** Runs, answers what waits for the owner with yes, and runs again. */
async function runAndApprove(world: ScenarioWorld): Promise<void> {
	await run(world);
	const waiting = await world.deps.db
		.select({ id: followUpQueue.id })
		.from(followUpQueue)
		.where(eq(followUpQueue.state, "pending_approval"));
	for (const row of waiting)
		await must(approveSend(world.deps, { queue_id: row.id }));
	await run(world);
}

const missedCall: Scenario = {
	takes_ms: 6 * MINUTE_MS,
	async play(world) {
		const person = await addPerson(world, "transactional");
		await addCall(world, {
			fromE164: person.phone,
			endReason: "caller_hangup",
		});
		world.advance(6 * MINUTE_MS);
		await run(world);
	},
};

const review: Scenario = {
	takes_ms: DAY_MS + MINUTE_MS,
	async play(world) {
		const person = await addPerson(world, "service");
		await addCompletedJob(world, person.id);
		world.advance(DAY_MS + MINUTE_MS);
		await run(world);
	},
};

const season: Scenario = {
	takes_ms: HOUR,
	async play(world) {
		const { deps } = world;
		const person = await addPerson(world, "marketing");
		await addCompletedJob(world, person.id);
		world.advance(HOUR);
		const zone = deps.config.locale.timezone ?? "";
		const today = () => localDate(deps.clock.now().getTime(), zone);
		/* A season's date is the 1st to the 28th: wait for one. */
		for (let i = 0; i < 4 && (today()?.d ?? 1) > 28; i++) world.advance(DAY_MS);
		const date = today();
		await must(
			setSetting(deps, {
				key: "seasons",
				value: {
					spring: {
						name: "Spring",
						send_month: date?.m,
						send_day: date?.d,
					},
				},
			}),
		);
		await campaignRun(world, "pre_season");
	},
};

const SCENARIOS: Readonly<Record<number, Scenario>> = {
	1: missedCall,
	26: missedCall,
	3: review,
	9: review,
	20: review,
	28: review,
	7: season,
	29: season,
	2: {
		takes_ms: 2 * HOUR,
		async play(world) {
			const person = await addPerson(world, "service");
			await addVisit(world, person.id, 25 * HOUR);
			world.advance(2 * HOUR);
			await run(world);
		},
	},
	13: {
		takes_ms: 2 * HOUR,
		async play(world) {
			const person = await addPerson(world, "service");
			const appointment_id = await addVisit(world, person.id, 25 * HOUR);
			await must(
				setAppointmentType(world.deps, { appointment_id, type: "pickup" }),
			);
			world.advance(2 * HOUR);
			await run(world);
		},
	},
	24: {
		takes_ms: 4 * HOUR,
		async play(world) {
			const person = await addPerson(world, "service");
			const appointment_id = await addVisit(world, person.id, HOUR);
			world.advance(2.5 * HOUR);
			await must(markNoShow(world.deps, { appointment_id }));
			world.advance(1.5 * HOUR);
			await run(world);
		},
	},
	4: {
		takes_ms: 31 * MINUTE_MS,
		async play(world) {
			const person = await addPerson(world, "service");
			await addLead(world, person.id, "new");
			world.advance(31 * MINUTE_MS);
			await run(world);
		},
	},
	8: {
		takes_ms: 2 * DAY_MS,
		async play(world) {
			const person = await addPerson(world, "service");
			const lead_id = await addLead(world, person.id, "quoted");
			await must(recordEstimateSent(world.deps, { lead_id, channel: "email" }));
			world.advance(2 * DAY_MS);
			await run(world);
		},
	},
	27: {
		takes_ms: 2 * DAY_MS,
		async play(world) {
			const person = await addPerson(world, "service");
			const product_request_id = await addRequest(world, person.id, "quote");
			await must(
				recordProductQuoteSent(world.deps, {
					product_request_id,
					channel: "email",
				}),
			);
			world.advance(2 * DAY_MS);
			await run(world);
		},
	},
	12: {
		takes_ms: 25 * HOUR,
		async play(world) {
			const person = await addPerson(world, "service");
			await addRequest(world, person.id, "hold");
			world.advance(25 * HOUR);
			await run(world);
		},
	},
	18: {
		takes_ms: MINUTE_MS,
		async play(world) {
			const person = await addPerson(world, "service");
			const { job_id } = await must(
				createJob(world.deps, { contact_id: person.id }),
			);
			await must(addJobEvent(world.deps, { job_id, kind: "arrival" }));
			world.advance(MINUTE_MS);
			await run(world);
		},
	},
	22: {
		takes_ms: 30 * DAY_MS,
		async play(world) {
			const person = await addPerson(world, "marketing");
			await addCompletedJob(world, person.id);
			world.advance(30 * DAY_MS);
			await run(world);
		},
	},
	15: {
		takes_ms: 2 * DAY_MS + MINUTE_MS,
		async play(world) {
			const person = await addPerson(world, "marketing");
			await addCompletedJob(world, person.id);
			world.advance(2 * DAY_MS + MINUTE_MS);
			await activePolicy(world, "referral_reward");
			await runAndApprove(world);
		},
	},
	23: {
		takes_ms: MINUTE_MS,
		async play(world) {
			const person = await addPerson(world, "marketing");
			await addCompletedJob(world, person.id);
			await addCompletedJob(world, person.id);
			await activePolicy(world, "repeat_customer");
			world.advance(MINUTE_MS);
			await runAndApprove(world);
		},
	},
	5: {
		takes_ms: 184 * DAY_MS,
		async play(world) {
			const person = await addPerson(world, "marketing");
			await addCompletedJob(world, person.id);
			world.advance(184 * DAY_MS);
			await campaignRun(world, "past_customer_inactive");
		},
	},
	11: {
		takes_ms: 30 * DAY_MS,
		async play(world) {
			const person = await addPerson(world, "marketing");
			await addLead(world, person.id, "quoted");
			world.advance(30 * DAY_MS);
			await campaignRun(world, "cold_lead_30_60_90");
		},
	},
	25: {
		takes_ms: MINUTE_MS,
		async play(world) {
			const person = await addPerson(world, "marketing");
			await addCompletedJob(world, person.id);
			world.advance(MINUTE_MS);
			const { announcement_id } = await must(
				addAnnouncement(world.deps, { subject: "cedar fencing" }),
			);
			await campaignRun(world, "announcement_run", announcement_id);
		},
	},
	10: {
		takes_ms: MINUTE_MS,
		async play(world) {
			await addCall(world, { urgent: true });
			world.advance(MINUTE_MS);
			await run(world);
		},
	},
	16: {
		takes_ms: MINUTE_MS,
		async play(world) {
			const person = await addPerson(world, "transactional");
			await recordInboundMessage(world.deps, {
				channel: "sms",
				provider: "simulated",
				provider_message_id: world.deps.ids.uuid(),
				from: person.phone,
				body: "Do you build decks?",
			});
			world.advance(MINUTE_MS);
			await run(world);
		},
	},
	14: {
		takes_ms: 61 * MINUTE_MS,
		async play(world) {
			const { db, clock } = world.deps;
			const person = await addPerson(world, "service");
			const id = await addVisit(world, person.id, 2 * DAY_MS);
			await db
				.update(appointments)
				.set({ status: "cancelled", updatedAt: clock.now() })
				.where(eq(appointments.id, id));
			world.advance(61 * MINUTE_MS);
			await run(world);
		},
	},
};

/** How long before now a world should start to play this function; undefined: it has none. */
export function scenarioTakesMs(functionNumber: number): number | undefined {
	return SCENARIOS[functionNumber]?.takes_ms;
}

export type ScenarioOutcome =
	| { outcome: "simulated"; outbox_id: string; trigger_id: string }
	| { outcome: "owner_task"; task_id: string }
	| { outcome: "refused"; reason: string };

async function refusalOf(
	world: ScenarioWorld,
	functionNumber: number,
	knew: ReadonlySet<string>,
): Promise<string> {
	const triggers: readonly string[] = triggersOf(functionNumber);
	const [row] = await world.deps.db
		.select()
		.from(followUpQueue)
		.where(eq(followUpQueue.functionNumber, functionNumber))
		.orderBy(desc(followUpQueue.createdAt))
		.limit(1);
	if (row !== undefined && row.state !== "sent")
		return row.state === "queued"
			? `queued until ${wordsForInstant(row.dueAt.getTime(), world.deps.config.locale.timezone ?? "UTC") ?? row.dueAt.toISOString()}`
			: `${row.state}${row.closedReason === null ? "" : `: ${row.closedReason}`}`;
	const preview = await previewFollowUps(world.deps, {
		now: world.deps.clock.now(),
	});
	const blocked = preview.blocked.find((b) => triggers.includes(b.trigger_id));
	if (blocked !== undefined) return `missing_fact: ${blocked.facts.join(", ")}`;
	const said = preview.entries.filter(
		(e) => triggers.includes(e.trigger_id) && e.reason !== null,
	);
	/* This scenario's own person, not one of an earlier try. */
	const entry = said.find((e) => !knew.has(e.contact_id)) ?? said[0];
	if (entry?.reason === "cap_reached")
		return entry.detail === null
			? entry.reason
			: `${entry.reason}: ${entry.detail}`;
	return entry?.reason ?? "nothing_due";
}

/** Plays one function's scenario on fictional records, and says what came of it. */
export async function playScenario(
	world: ScenarioWorld,
	functionNumber: number,
): Promise<ScenarioOutcome> {
	const fn = AUTOMATION_FUNCTIONS.find((f) => f.number === functionNumber);
	if (fn === undefined) return { outcome: "refused", reason: "no_function" };
	const scenario = SCENARIOS[functionNumber];
	if (scenario === undefined) {
		const id = fn.triggers[0]?.id ?? "";
		return {
			outcome: "refused",
			reason: Object.hasOwn(NOT_RUNNABLE, id)
				? NOT_RUNNABLE[id as keyof typeof NOT_RUNNABLE]
				: "no scenario",
		};
	}
	const { db } = world.deps;
	const boxed = () =>
		db
			.select({ id: followUpOutbox.id, trigger: followUpOutbox.triggerId })
			.from(followUpOutbox)
			.innerJoin(followUpQueue, eq(followUpQueue.id, followUpOutbox.queueId))
			.where(eq(followUpQueue.functionNumber, functionNumber));
	const raised = () =>
		db
			.select({ id: followUpTaskKeys.taskId })
			.from(followUpTaskKeys)
			.where(eq(followUpTaskKeys.reason, "visit_cancelled"));
	const before = new Set((await boxed()).map((row) => row.id));
	const tasksBefore = new Set((await raised()).map((row) => row.id));
	const knew = new Set(
		(await db.select({ id: contacts.id }).from(contacts)).map((row) => row.id),
	);
	await prepareFunction(world.deps, functionNumber);
	await scenario.play(world);
	const made = (await boxed()).find((row) => !before.has(row.id));
	if (made !== undefined)
		return {
			outcome: "simulated",
			outbox_id: made.id,
			trigger_id: made.trigger,
		};
	if (functionNumber === 14) {
		const task = (await raised()).find((row) => !tasksBefore.has(row.id));
		if (task !== undefined) return { outcome: "owner_task", task_id: task.id };
	}
	return {
		outcome: "refused",
		reason: await refusalOf(world, functionNumber, knew),
	};
}

/** Which functions send through a campaign run the owner approves. */
export const CAMPAIGN_TRIGGER_IDS: readonly string[] = CAMPAIGN_TRIGGERS;
