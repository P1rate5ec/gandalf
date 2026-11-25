import { EXTRA_ITEMS } from "../../domain/automations/index.js";
import { INVOICE_TRIGGER } from "../../domain/automations/run/runnable.js";
import type { ServiceDeps } from "../deps.js";
import { loadContext } from "../follow_ups/context.js";

/** Whether invoice reminders are on, and what the owner has not set (nothing goes without it). */
export async function invoiceReminders(
	deps: ServiceDeps,
): Promise<{ on: boolean; gaps: string[] }> {
	const ctx = await loadContext(deps, deps.clock.now());
	const item = EXTRA_ITEMS.find((i) => i.id === "invoice_reminders");
	const { settings } = ctx;
	const gaps = [
		settings.invoice_reminder_days === undefined && "the days",
		settings.caps?.[INVOICE_TRIGGER]?.max_sends_per_trigger === undefined &&
			"the number of reminders per invoice",
		settings.quiet_hours === undefined && "quiet hours",
		settings.per_trigger_per_day === undefined &&
			settings.caps?.[INVOICE_TRIGGER]?.per_trigger_per_day === undefined &&
			"a daily limit",
		ctx.business_name === null && "the business name",
		!ctx.templates.some((t) => t.trigger_id === INVOICE_TRIGGER) &&
			"an approved template",
	].filter((gap) => gap !== false);
	return {
		on: item !== undefined && ctx.switches[item.switch.key] === true,
		gaps,
	};
}
