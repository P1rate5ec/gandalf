import { z } from "zod";
import { acknowledgeUrgentCall } from "../../services/follow_ups/owner_consent.js";
import * as facts from "../../services/owner/approval_facts.js";
import {
	assistantHistory,
	consentOf,
	recentTaskStates,
} from "../../services/owner/business_reads.js";
import {
	acknowledgeOwnerAlert,
	listOwnerAlerts,
} from "../../services/owner/owner_alerts.js";
import { about } from "./about.js";
import { NOT_FOUND, settle, uuid } from "./results.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** The front desk's records: alerts, consent (read only) and what the assistant itself did. */

const alerts = defineOwnerTool({
	name: "list_owner_alerts",
	scope: "owner",
	description: "Emergency alerts nobody has acknowledged.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the alerts",
	async execute(ctx) {
		const rows = await listOwnerAlerts(ctx.deps, { unacknowledged: true });
		return {
			status: "ok",
			data: {
				alerts: rows.map((r) => ({
					alert_id: r.id,
					kind: r.kind,
					status: r.status,
					call_id: r.callId,
					task_id: r.taskId,
					at: r.createdAt.toISOString(),
				})),
			},
		};
	},
});

const acknowledge = defineOwnerTool({
	name: "acknowledge_alert",
	scope: "owner",
	description:
		"Record that the owner has seen an alert. The urgent task stays open. The owner is asked to approve it.",
	args: z.strictObject({ alert_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "acknowledge an EMERGENCY alert",
	record: about("alert_id", facts.alertFacts),
	execute: (ctx, a) =>
		settle(acknowledgeOwnerAlert(ctx.deps, { ...a, by: "owner" })),
});

const acknowledgeCall = defineOwnerTool({
	name: "acknowledge_urgent_call",
	scope: "owner",
	description:
		"Record that the owner has seen an urgent call, so its alert texts stop. The owner is asked to approve it.",
	args: z.strictObject({ call_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "acknowledge an URGENT call; its alerts stop",
	record: about("call_id", facts.callFacts),
	execute: (ctx, a) => settle(acknowledgeUrgentCall(ctx.deps, a)),
});

const consent = defineOwnerTool({
	name: "show_consent",
	scope: "owner",
	description:
		"A contact's message consents, opt-outs and open complaints. Reading only; the owner changes these on the inspection pages.",
	args: z.strictObject({ contact_id: uuid }),
	effects: () => ["read"],
	summary: () => "look at a contact's consent",
	async execute(ctx, a) {
		const seen = await consentOf(ctx.deps, a.contact_id);
		return seen === undefined
			? NOT_FOUND
			: settle({ ok: true as const, value: seen });
	},
});

const history = defineOwnerTool({
	name: "show_history",
	scope: "owner",
	description:
		"What the assistant did: its latest tool runs from the audit trail, and its latest tasks.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at what the assistant did",
	async execute(ctx) {
		return settle({
			ok: true as const,
			value: {
				entries: await assistantHistory(ctx.deps),
				tasks: await recentTaskStates(ctx.deps),
			},
		});
	},
});

export const DESK_TOOLS: readonly AnyOwnerTool[] = [
	alerts,
	acknowledge,
	acknowledgeCall,
	consent,
	history,
];
