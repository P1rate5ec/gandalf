import { asc, eq } from "drizzle-orm";
import {
	contacts,
	followUpOutbox,
	followUpQueue,
	tasks,
} from "../../../src/db/schema.js";
import type { SettingKey } from "../../../src/domain/automations/run/settings.js";
import type { TemplateTrigger } from "../../../src/domain/automations/run/templates.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import {
	recordConsent,
	setContactTimezone,
} from "../../../src/services/follow_ups/owner_consent.js";
import {
	createJob,
	markJobComplete,
} from "../../../src/services/follow_ups/owner_jobs.js";
import {
	setSetting,
	setSwitch,
} from "../../../src/services/follow_ups/owner_switches.js";
import {
	approveTemplate,
	createTemplateDraft,
} from "../../../src/services/follow_ups/owner_templates.js";
import { runFollowUps } from "../../../src/services/follow_ups/run.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export { START };

/** A Monday at 10:00 in Toronto; quiet hours 21:00 to 08:00. Fictitious names and numbers. */
export const CONFIG = {
	business: { name: "Example Build Co" },
	locale: { timezone: "America/Toronto", default_country: "CA" },
};

export interface World {
	readonly deps: TestDeps;
	readonly now: () => Date;
	advance(ms: number): void;
	run(): ReturnType<typeof runFollowUps>;
	close(): Promise<void>;
}

/** The least the owner must set before anything can go: quiet hours and a daily cap. */
export async function createWorld(
	settings: Partial<Record<SettingKey, unknown>> = {},
	config: Record<string, unknown> = CONFIG,
): Promise<World> {
	const deps = await createTestDeps(config);
	const world: World = {
		deps,
		now: () => deps.clock.now(),
		advance: (ms) => deps.clock.advance(ms),
		run: () => runFollowUps(deps, { now: deps.clock.now() }),
		close: () => deps.close(),
	};
	for (const [key, value] of Object.entries({
		quiet_hours: { start: "21:00", end: "08:00" },
		per_trigger_per_day: 50,
		...settings,
	}))
		await must(setSetting(deps, { key, value }));
	return world;
}

export async function must<T>(
	result: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>,
): Promise<T> {
	const done = await result;
	if (!done.ok) throw new Error(`refused: ${JSON.stringify(done.error)}`);
	return done.value;
}

let phone = 1000;
/** A contact with a number of their own, and consent for the purpose given. */
export async function contactWith(
	w: World,
	purpose: "transactional" | "service" | "marketing" | null = "service",
	extra: Partial<typeof contacts.$inferInsert> = {},
): Promise<{ id: string; phone: string }> {
	phone++;
	const phoneE164 = extra.phoneE164 ?? `+1416555${phone}`;
	const [row] = await w.deps.db
		.insert(contacts)
		.values({
			fullName: "Pat Example",
			phoneOwnership: "caller_id",
			...extra,
			phoneE164,
		})
		.returning({ id: contacts.id });
	if (row === undefined) throw new Error("no contact");
	if (purpose !== null) {
		await must(
			recordConsent(w.deps, {
				contact_id: row.id,
				channel: "sms",
				purpose,
				status: "given",
				source: "in_person",
				wording_version: "v1",
			}),
		);
		if (purpose === "marketing")
			await must(
				setContactTimezone(w.deps, {
					contact_id: row.id,
					timezone: "America/Toronto",
				}),
			);
		w.advance(1000);
	}
	return { id: row.id, phone: String(phoneE164) };
}

export async function approved(
	w: World,
	trigger: TemplateTrigger,
	body: string = STARTER_TEMPLATES[trigger],
	channel: "sms" | "email" = "sms",
): Promise<void> {
	const draft = await must(
		createTemplateDraft(w.deps, { trigger_id: trigger, channel, body }),
	);
	await must(approveTemplate(w.deps, { template_id: draft.template_id }));
}

export async function on(w: World, functionNumber: number): Promise<void> {
	await must(
		setSwitch(w.deps, { function_number: functionNumber, enabled: true }),
	);
}
export async function off(w: World, functionNumber: number): Promise<void> {
	await must(
		setSwitch(w.deps, { function_number: functionNumber, enabled: false }),
	);
}

export async function completedJob(
	w: World,
	contactId: string,
	serviceId?: string,
): Promise<string> {
	const job = await must(
		createJob(w.deps, {
			contact_id: contactId,
			...(serviceId === undefined ? {} : { service_id: serviceId }),
		}),
	);
	await must(markJobComplete(w.deps, { job_id: job.job_id }));
	return job.job_id;
}

export const outbox = (w: World) =>
	w.deps.db
		.select()
		.from(followUpOutbox)
		.orderBy(asc(followUpOutbox.deliveredAt));
export const queue = (w: World) =>
	w.deps.db.select().from(followUpQueue).orderBy(asc(followUpQueue.createdAt));
export const sentFor = async (w: World, trigger: string) =>
	(await outbox(w)).filter((row) => row.triggerId === trigger);
export const ownerTasks = (w: World) =>
	w.deps.db.select().from(tasks).where(eq(tasks.status, "open"));

/*
 * F-03a (map item 15): the review world, the due job and the inbound text of runner.test.ts,
 * copied here so the office's hold tests can stand on the same world. runner.test.ts keeps its own.
 */
export const REVIEW = "review_after_completion";

export async function reviewWorld(): Promise<World> {
	const world = await createWorld({
		review_wait_minutes: 60,
		review_link: "https://reviews.example/leave",
	});
	await approved(world, REVIEW);
	return world;
}

export async function dueJob(
	world: World,
): Promise<{ contact: { id: string; phone: string }; job: string }> {
	const contact = await contactWith(world);
	const job = await completedJob(world, contact.id);
	world.advance(2 * HOUR);
	return { contact, job };
}

export const text = (
	world: World,
	from: string,
	body: string,
	id: string = `m-${body}-${world.now().getTime()}`,
	channel: "sms" | "email" = "sms",
) =>
	recordInboundMessage(world.deps, {
		channel,
		provider: "simulated",
		provider_message_id: id,
		from,
		body,
	});
