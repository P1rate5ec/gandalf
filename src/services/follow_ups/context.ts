import { and, asc, eq, inArray } from "drizzle-orm";
import {
	followUpSettings,
	followUpSwitches,
	messageTemplates,
} from "../../db/schema.js";
import { triggerInfo } from "../../domain/automations/engine/switches.js";
import {
	RUNNABLE_TRIGGERS,
	type RunnableTrigger,
} from "../../domain/automations/run/runnable.js";
import {
	type Settings,
	settingsFromRows,
} from "../../domain/automations/run/settings.js";
import { STOP_CONFIRMATION } from "../../domain/automations/run/templates.js";
import type { ServiceDeps } from "../deps.js";

/*
 * What one run reads once: the owner's settings, switches and approved templates, at one
 * instant. A switch table that cannot be read is every switch off, and is reported.
 */

export type SendChannel = "sms" | "email";

export interface ApprovedTemplate {
	readonly id: string;
	readonly trigger_id: string;
	readonly channel: string;
	readonly version: number;
	readonly body: string;
}

export interface FollowUpContext {
	readonly deps: ServiceDeps;
	readonly now: Date;
	readonly now_ms: number;
	readonly settings: Settings;
	readonly switches: Readonly<Record<string, boolean>>;
	readonly switches_readable: boolean;
	readonly templates: readonly ApprovedTemplate[];
	readonly timezone: string;
	readonly business_name: string | null;
}

export async function readSwitches(
	deps: ServiceDeps,
): Promise<Record<string, boolean> | undefined> {
	try {
		const rows = await deps.db.select().from(followUpSwitches);
		return Object.fromEntries(
			rows.map((row) => [row.switchKey, row.enabled === true]),
		);
	} catch {
		return undefined;
	}
}

export async function readSettings(deps: ServiceDeps): Promise<Settings> {
	const rows = await deps.db.select().from(followUpSettings);
	return settingsFromRows(rows);
}

/** Settings and templates are read here; a failure of either fails the whole run. */
export async function loadContext(
	deps: ServiceDeps,
	now: Date,
): Promise<FollowUpContext> {
	const switches = await readSwitches(deps);
	const templates = await deps.db
		.select({
			id: messageTemplates.id,
			trigger_id: messageTemplates.triggerId,
			channel: messageTemplates.channel,
			version: messageTemplates.version,
			body: messageTemplates.body,
		})
		.from(messageTemplates)
		.where(
			and(
				eq(messageTemplates.status, "approved"),
				inArray(messageTemplates.triggerId, [
					...RUNNABLE_TRIGGERS,
					STOP_CONFIRMATION,
				]),
			),
		)
		.orderBy(asc(messageTemplates.triggerId));
	return {
		deps,
		now,
		now_ms: now.getTime(),
		settings: await readSettings(deps),
		switches: switches ?? {},
		switches_readable: switches !== undefined,
		templates,
		timezone: deps.config.locale.timezone ?? "",
		business_name: deps.config.business.name ?? null,
	};
}

export function templateFor(
	ctx: FollowUpContext,
	triggerId: string,
	channel: string,
): ApprovedTemplate | undefined {
	return ctx.templates.find(
		(t) => t.trigger_id === triggerId && t.channel === channel,
	);
}

/** The channels any function owning the trigger may use: text, then email. */
export function channelsOf(triggerId: RunnableTrigger): SendChannel[] {
	const owners = triggerInfo(triggerId)?.owners ?? [];
	const out: SendChannel[] = [];
	if (owners.some((f) => f.channels.includes("text"))) out.push("sms");
	if (owners.some((f) => f.channels.includes("email"))) out.push("email");
	return out;
}

/** decide()'s settings record, from the owner's rows (nothing added, nothing raised). */
export function engineSettings(settings: Settings): Record<string, unknown> {
	const caps: Record<string, unknown> = {};
	for (const trigger of RUNNABLE_TRIGGERS) {
		const own = settings.caps?.[trigger];
		const perDay = own?.per_trigger_per_day ?? settings.per_trigger_per_day;
		caps[trigger] = {
			...(own ?? {}),
			...(perDay === undefined ? {} : { per_trigger_per_day: perDay }),
		};
	}
	const out: Record<string, unknown> = { caps };
	for (const key of [
		"cross_function_per_contact_per_day",
		"lead_follow_up_max_sends",
		"first_reply_window_minutes",
	] as const)
		if (settings[key] !== undefined) out[key] = settings[key];
	return out;
}
