import { inArray } from "drizzle-orm";
import {
	appointments,
	calls,
	contacts,
	leads,
	messageTemplates,
	productRequests,
	products,
} from "../../db/schema.js";
import { owningFunctions } from "../../domain/automations/engine/switches.js";
import { AUTOMATION_FUNCTIONS } from "../../domain/automations/index.js";
import {
	isRunnableTrigger,
	type RunnableTrigger,
} from "../../domain/automations/run/runnable.js";
import type { SettingKey } from "../../domain/automations/run/settings.js";
import {
	MISSED_CALL_WITH_LINK,
	STARTER_TEMPLATES,
} from "../../domain/automations/run/templates.js";
import type { ServiceDeps } from "../deps.js";
import type { OwnerResult } from "./owner_common.js";
import { recordConsent, setContactTimezone } from "./owner_consent.js";
import { createJob, markJobComplete } from "./owner_jobs.js";
import { setSetting, setSwitch } from "./owner_switches.js";
import { approveTemplate, createTemplateDraft } from "./owner_templates.js";

/*
 * FICTIONAL records for trying the follow-up functions: the test drive and the tests only
 * (src/cli/testdrive_follow_ups.ts refuses any other database). Every person is marked
 * seeded and has a number of the fictional 555-01xx block. Settings, wording and consent
 * go through the same owner services a real owner uses; nothing here bypasses the engine.
 */

export interface ScenarioWorld {
	readonly deps: ServiceDeps;
	/** Moves the world's own clock (deps.clock) forward. */
	advance(ms: number): void;
}

export async function must<T>(result: Promise<OwnerResult<T>>): Promise<T> {
	const done = await result;
	if (!done.ok) throw new Error(`scenario refused: ${done.error.message}`);
	return done.value;
}

const SETTINGS: Partial<Record<SettingKey, unknown>> = {
	quiet_hours: { start: "21:00", end: "08:00" },
	per_trigger_per_day: 500,
	owner_alert_addresses: ["+14165550199"],
	owner_alert_interval_minutes: 10,
	missed_call_wait_minutes: 5,
	// The test drive shows a text-back going (into the simulated outbox) without a yes each time;
	// a real line starts with "owner_approves_each" (D-165).
	missed_call_text_back_sending: "automatic",
	booking_link: "https://book.example/visit",
	reminder_offsets_minutes: { estimate_visit: [1440], pickup: [1440] },
	no_show_wait_minutes: 60,
	lead_wait_minutes: 30,
	lead_second_wait_minutes: 1440,
	lead_follow_up_max_sends: 2,
	hold_wait_minutes: 1440,
	hold_notice_minutes: 1440,
	review_wait_minutes: 1440,
	review_link: "https://review.example/us",
	referral_wait_minutes: 2880,
	check_in_days: 30,
	lapsed_buyer_days: 90,
	repeat_customer_min_jobs: 2,
	repeat_offer_window_days: 180,
	sendable_job_events: ["arrival", "milestone", "delay"],
	first_reply_window_minutes: 30,
	cancellation_task_wait_minutes: 60,
	services: {
		decking: {
			name: "decking",
			warranty_days: 365,
			warranty_notice_days: 30,
			maintenance_days: 365,
			seasons: ["spring"],
		},
	},
};

/** The runnable triggers a function owns. */
export function triggersOf(functionNumber: number): RunnableTrigger[] {
	const fn = AUTOMATION_FUNCTIONS.find((f) => f.number === functionNumber);
	return (fn?.triggers ?? []).map((t) => t.id).filter(isRunnableTrigger);
}

const isStarter = (body: string): boolean =>
	body === MISSED_CALL_WITH_LINK ||
	Object.values(STARTER_TEMPLATES).includes(body);

/** 26 carries the booking link when the site has an address to link to; 1 and no site: plain. */
function starterWording(
	deps: ServiceDeps,
	functionNumber: number,
	trigger: RunnableTrigger,
): string {
	return trigger === "missed_call" &&
		functionNumber === 26 &&
		deps.booking_links !== undefined
		? MISSED_CALL_WITH_LINK
		: STARTER_TEMPLATES[trigger];
}

/**
 * Settings, approved starter wording and the one switch: the functions that share a
 * trigger with it are turned off, so what goes out is this function's.
 */
export async function prepareFunction(
	deps: ServiceDeps,
	functionNumber: number,
): Promise<void> {
	for (const [key, value] of Object.entries(SETTINGS))
		await must(setSetting(deps, { key, value }));
	const triggers = triggersOf(functionNumber);
	if (triggers.length > 0) {
		const rows = await deps.db
			.select()
			.from(messageTemplates)
			.where(inArray(messageTemplates.triggerId, triggers));
		for (const trigger_id of triggers) {
			const body = starterWording(deps, functionNumber, trigger_id);
			const approved = rows.find(
				(r) =>
					r.triggerId === trigger_id &&
					r.channel === "sms" &&
					r.status === "approved",
			);
			/* Wording someone wrote stays; the other starter wording of this trigger does not. */
			if (
				approved !== undefined &&
				(approved.body === body || !isStarter(approved.body))
			)
				continue;
			const { template_id } = await must(
				createTemplateDraft(deps, {
					trigger_id,
					channel: "sms",
					body,
				}),
			);
			await must(approveTemplate(deps, { template_id }));
		}
	}
	for (const other of new Set(triggers.flatMap((t) => owningFunctions(t))))
		if (other !== functionNumber)
			await must(setSwitch(deps, { function_number: other, enabled: false }));
	await must(
		setSwitch(deps, { function_number: functionNumber, enabled: true }),
	);
}

const AREAS = ["416", "647", "437", "905", "289", "226", "519", "613"];

export interface Person {
	readonly id: string;
	readonly phone: string;
}

export async function addPerson(
	world: ScenarioWorld,
	purpose: "transactional" | "service" | "marketing",
): Promise<Person> {
	const { deps } = world;
	const had = await deps.db
		.select({ phone: contacts.phoneE164 })
		.from(contacts);
	const taken = new Set(had.map((row) => row.phone));
	let phone: string | undefined;
	for (const area of AREAS)
		for (let n = 10; n < 99 && phone === undefined; n++) {
			const one = `+1${area}55501${n}`;
			if (!taken.has(one)) phone = one;
		}
	if (phone === undefined)
		throw new Error("no fictional number is left: start again with --fresh");
	const id = deps.ids.uuid();
	await deps.db.insert(contacts).values({
		id,
		fullName: `Fictional Customer ${phone.slice(-4)}`,
		phoneE164: phone,
		phoneOwnership: "caller_id",
		isSeeded: true,
		createdAt: deps.clock.now(),
		updatedAt: deps.clock.now(),
	});
	await must(
		recordConsent(deps, {
			contact_id: id,
			channel: "sms",
			purpose,
			status: "given",
			source: "in_person",
			wording_version: "fictional-1",
		}),
	);
	if (purpose === "marketing")
		await must(
			setContactTimezone(deps, { contact_id: id, timezone: "America/Toronto" }),
		);
	world.advance(1000);
	return { id, phone };
}

export async function addCall(
	world: ScenarioWorld,
	values: Partial<typeof calls.$inferInsert>,
): Promise<string> {
	const { deps } = world;
	const id = deps.ids.uuid();
	await deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "fictional",
		providerCallId: `fictional-${id}`,
		startedAt: deps.clock.now(),
		endedAt: deps.clock.now(),
		isSimulated: true,
		isSeeded: true,
		...values,
	});
	return id;
}

export async function addVisit(
	world: ScenarioWorld,
	contactId: string,
	in_ms: number,
): Promise<string> {
	const { deps } = world;
	const now = deps.clock.now();
	const startsAt = new Date(now.getTime() + in_ms);
	const id = deps.ids.uuid();
	await deps.db.insert(appointments).values({
		id,
		contactId,
		resourceId: `fictional-${id}`,
		startsAt,
		endsAt: new Date(startsAt.getTime() + 3_600_000),
		isSeeded: true,
		createdAt: now,
		updatedAt: now,
	});
	return id;
}

export async function addLead(
	world: ScenarioWorld,
	contactId: string,
	status: "new" | "quoted",
): Promise<string> {
	const { deps } = world;
	const id = deps.ids.uuid();
	await deps.db.insert(leads).values({
		id,
		contactId,
		kind: "construction",
		status,
		isSeeded: true,
		createdAt: deps.clock.now(),
		updatedAt: deps.clock.now(),
	});
	return id;
}

export async function addRequest(
	world: ScenarioWorld,
	contactId: string,
	kind: "hold" | "quote",
): Promise<string> {
	const { deps } = world;
	const productId = deps.ids.uuid();
	await deps.db.insert(products).values({
		id: productId,
		sku: `FICTIONAL-${productId}`,
		name: "Cedar Panel",
		isSeeded: true,
		updatedAt: deps.clock.now(),
	});
	const id = deps.ids.uuid();
	await deps.db.insert(productRequests).values({
		id,
		contactId,
		productId,
		quantity: 2,
		kind,
		status: "approved",
		isSeeded: true,
		createdAt: deps.clock.now(),
		updatedAt: deps.clock.now(),
	});
	return id;
}

export async function addCompletedJob(
	world: ScenarioWorld,
	contact_id: string,
): Promise<string> {
	const { job_id } = await must(
		createJob(world.deps, { contact_id, service_id: "decking" }),
	);
	await must(markJobComplete(world.deps, { job_id }));
	return job_id;
}
