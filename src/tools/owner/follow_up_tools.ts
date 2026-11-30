import { z } from "zod";
import { AUTOMATION_FUNCTIONS } from "../../domain/automations/index.js";
import { CAMPAIGN_TRIGGERS } from "../../domain/automations/run/runnable.js";
import { SETTING_KEYS } from "../../domain/automations/run/settings.js";
import {
	functionsBoard,
	simulateFunction,
} from "../../services/follow_ups/board.js";
import {
	campaignSha,
	campaignWording,
} from "../../services/follow_ups/campaign_shown.js";
import {
	followUpsView,
	getOutboxMessage,
	listOutbox,
} from "../../services/follow_ups/console.js";
import {
	addAnnouncement,
	approveCampaignRun,
	cancelCampaignRun,
	prepareCampaignRun,
} from "../../services/follow_ups/owner_campaigns.js";
import { approveSend } from "../../services/follow_ups/owner_offers.js";
import {
	setSetting,
	setSwitch,
} from "../../services/follow_ups/owner_switches.js";
import {
	approveTemplate,
	createTemplateDraft,
} from "../../services/follow_ups/owner_templates.js";
import { declineShownFollowUp } from "../../services/follow_ups/waiting.js";
import * as facts from "../../services/owner/approval_facts.js";
import { templateById } from "../../services/owner/business_reads.js";
import { SHA256_ARG } from "../../services/owner/sha256_fields.js";
import { about } from "./about.js";
import {
	CHANGED,
	found,
	NOT_FOUND,
	outside,
	sameShown,
	settle,
	uuid,
	uuidOrNone,
} from "./results.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
} from "./types.js";

/**
 * The 30 follow-up functions, for the owner's agents. Looking and drafting are free. A switch,
 * a setting, a wording, a campaign or a message goes through the owner's approval with the
 * exact words, count or name in the payload, and is refused if the record has changed since.
 */

const functionNumber = z.int().min(1).max(30);
const key = z.string().regex(/^[a-z][a-z0-9_]{0,60}$/);
const body = z.string().min(1).max(600);
const channel = z.enum(["sms", "email"]);
/** The hash of what the owner was shown, as the list gave it. */
const sha256 = SHA256_ARG;
/** The server's own hashes: a waiting message's, as list_waiting_messages gives it. */
const queuedSha256 = {
	server: async (ctx: OwnerToolContext, a: { queue_id: string }) => ({
		payload_sha256:
			(await view(ctx)).waiting.find((w) => w.id === a.queue_id)
				?.payload_sha256 ?? undefined,
	}),
};
/** A campaign's, as list_campaigns gives it. */
const campaignSha256 = {
	server: async (ctx: OwnerToolContext, a: { campaign_id: string }) => ({
		content_sha256: await campaignSha(ctx.deps.db, a.campaign_id),
	}),
};
const view = (ctx: OwnerToolContext) =>
	followUpsView(ctx.deps, { now: ctx.deps.clock.now() });
const nameOf = (number: number) =>
	AUTOMATION_FUNCTIONS.find((f) => f.number === number)?.owner_name;

const showFunctions = defineOwnerTool({
	name: "show_functions",
	scope: "owner",
	description:
		"The 30 follow-up functions: each one's number, name, switch, what it is waiting for and its last decision.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the 30 functions",
	async execute(ctx) {
		const rows = await functionsBoard(ctx.deps, { now: ctx.deps.clock.now() });
		return {
			status: "ok",
			data: {
				functions: rows.map((r) => ({
					number: r.number,
					name: r.name,
					state: r.state,
					switch_on: r.switch_on,
					waiting_for: r.waiting_for,
					last_outcome: r.last?.outcome ?? null,
					last_reason: r.last?.reason ?? null,
					last_at: r.last?.at?.toISOString() ?? null,
					note: r.note,
				})),
			},
		};
	},
});

const switchFunction = defineOwnerTool({
	name: "switch_function",
	scope: "owner",
	description:
		"Turn one of the 30 functions on or off, by its number and its exact name. The owner is asked to approve it.",
	args: z.strictObject({
		function_number: functionNumber,
		function_name: z.string().min(1).max(120),
		enabled: z.boolean(),
	}),
	refuse: (a) =>
		nameOf(a.function_number) === a.function_name ? undefined : "name_mismatch",
	effects: () => ["owner_rule"],
	summary: (a) =>
		`turn ${a.enabled ? "ON" : "off"} function ${a.function_number}, ${a.function_name}`,
	execute: (ctx, a) => settle(setSwitch(ctx.deps, a)),
});

const tryFunction = defineOwnerTool({
	name: "try_function",
	scope: "owner",
	description:
		"Run one function once over what is on record, into the simulated outbox. Its switch has to be on and every rule of the engine holds. The owner is asked to approve it.",
	args: z.strictObject({ function_number: functionNumber }),
	effects: () => ["send"],
	summary: (a) =>
		`run function ${a.function_number}, ${nameOf(a.function_number) ?? "unknown"}, once`,
	execute: (ctx, a) => settle(simulateFunction(ctx.deps, a)),
});

const outbox = defineOwnerTool({
	name: "list_outbox",
	scope: "owner",
	description: "The messages the follow-ups put in the simulated outbox.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the outbox",
	async execute(ctx) {
		const rows = (await listOutbox(ctx.deps)).slice(0, 40);
		return {
			status: "ok",
			data: {
				messages: rows.map((r) => ({
					id: r.id,
					trigger_id: r.trigger_id,
					function_number: r.function_number,
					channel: r.channel,
					to: r.to,
					at: r.at.toISOString(),
				})),
			},
		};
	},
});

const readOutbox = defineOwnerTool({
	name: "read_outbox_message",
	scope: "owner",
	description: "One simulated message with its words.",
	args: z.strictObject({ message_id: uuid }),
	effects: () => ["read"],
	summary: () => "read a simulated message",
	async execute(ctx, a) {
		const row = await getOutboxMessage(ctx.deps, a.message_id);
		if (row === undefined) return NOT_FOUND;
		return found(
			{
				id: row.id,
				trigger_id: row.trigger_id,
				to: row.to,
				at: row.at.toISOString(),
			},
			[outside("outbox.body", row.id, { message: row.body })],
		);
	},
});

const waiting = defineOwnerTool({
	name: "list_waiting_messages",
	scope: "owner",
	description:
		"The follow-up messages that wait for the owner's answer, with their words.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the messages that wait",
	async execute(ctx) {
		const rows = (await view(ctx)).waiting;
		return found(
			{
				waiting: rows.map((r) => ({
					queue_id: r.id,
					trigger_id: r.trigger_id,
					to: r.to,
					payload_sha256: r.payload_sha256,
				})),
			},
			rows.map((r) => outside("waiting.body", r.id, { message: r.body })),
		);
	},
});

const release = defineOwnerTool({
	name: "release_message",
	scope: "owner",
	description:
		"Let one waiting message go to the engine: its id, its hash and its exact words, as list_waiting_messages gave them. The owner is asked to approve it.",
	args: z.strictObject({
		queue_id: uuid,
		payload_sha256: sha256,
		to: z.string().max(100),
		body,
	}),
	effects: () => ["send"],
	summary: (a) => `let a message to ${a.to} go`,
	sha256: queuedSha256,
	async execute(ctx, a) {
		const row = (await view(ctx)).waiting.find((w) => w.id === a.queue_id);
		if (row === undefined) return NOT_FOUND;
		if (
			row.body === null ||
			row.to !== a.to ||
			row.payload_sha256 !== a.payload_sha256 ||
			!sameShown(row.body, a.body)
		)
			return CHANGED;
		return settle(
			approveSend(ctx.deps, {
				queue_id: a.queue_id,
				payload_sha256: a.payload_sha256,
			}),
		);
	},
});

const drop = defineOwnerTool({
	name: "drop_message",
	scope: "owner",
	description:
		"Throw away one waiting message: its id and its hash, as list_waiting_messages gave them. The owner is asked to approve it.",
	args: z.strictObject({ queue_id: uuid, payload_sha256: sha256 }),
	effects: () => ["owner_rule"],
	summary: () => "throw away a waiting message",
	sha256: queuedSha256,
	record: about("queue_id", facts.queuedFacts),
	// The no covers the words that stand now: a message whose words changed since stays.
	execute: (ctx, a) =>
		settle(
			declineShownFollowUp(ctx.deps, {
				queue_id: a.queue_id,
				shown_sha256: a.payload_sha256,
			}),
		),
});

const wordings = defineOwnerTool({
	name: "list_wordings",
	scope: "owner",
	description: "The wording of each follow-up: drafts and approved versions.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the wording",
	async execute(ctx) {
		const rows = (await view(ctx)).templates;
		return found(
			{
				wordings: rows.map((r) => ({
					template_id: r.id,
					trigger_id: r.trigger_id,
					channel: r.channel,
					version: r.version,
					status: r.status,
				})),
			},
			rows.map((r) => outside("template.body", r.id, { wording: r.body })),
		);
	},
});

const draftWording = defineOwnerTool({
	name: "draft_wording",
	scope: "owner",
	description:
		"Write a draft wording for a follow-up. It names {{business_name}}, says how to STOP, and states no price. Nothing uses it yet.",
	args: z.strictObject({ trigger_id: key, channel, body }),
	effects: () => ["draft"],
	summary: (a) => `draft wording for ${a.trigger_id}`,
	execute: (ctx, a) => settle(createTemplateDraft(ctx.deps, a)),
});

const useWording = defineOwnerTool({
	name: "use_wording",
	scope: "owner",
	description:
		"Put a draft wording in use, with its exact words. The owner is asked to approve it.",
	args: z.strictObject({ template_id: uuid, trigger_id: key, channel, body }),
	effects: () => ["owner_rule"],
	summary: (a) => `use new wording for ${a.trigger_id}`,
	async execute(ctx, a) {
		const row = await templateById(ctx.deps, a.template_id);
		if (row === undefined) return NOT_FOUND;
		if (
			row.triggerId !== a.trigger_id ||
			row.channel !== a.channel ||
			row.body !== a.body.trim()
		)
			return CHANGED;
		return settle(approveTemplate(ctx.deps, { template_id: a.template_id }));
	},
});

const settings = defineOwnerTool({
	name: "list_follow_up_settings",
	scope: "owner",
	description: "Every follow-up setting and its value; null is not set.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the follow-up settings",
	async execute(ctx) {
		const rows = (await view(ctx)).settings;
		const hidden = (k: string) => k === "owner_alert_addresses";
		return {
			status: "ok",
			data: {
				settings: rows.map((r) => ({
					key: r.key,
					value: hidden(r.key) && r.value !== null ? "set" : r.value,
				})),
			},
		};
	},
});

const setFollowUp = defineOwnerTool({
	name: "set_follow_up_setting",
	scope: "owner",
	description:
		"Set one follow-up setting, its value as JSON; null unsets it. The owner is asked to approve it.",
	args: z.strictObject({
		key: z.enum(SETTING_KEYS as [string, ...string[]]),
		value_json: z.string().min(1).max(4000),
	}),
	refuse(a) {
		try {
			JSON.parse(a.value_json);
			return undefined;
		} catch {
			return "value_not_json";
		}
	},
	effects: () => ["owner_rule"],
	summary: (a) => `set ${a.key} to ${a.value_json.slice(0, 80)}`,
	execute: (ctx, a) =>
		settle(
			setSetting(ctx.deps, { key: a.key, value: JSON.parse(a.value_json) }),
		),
});

const campaigns = defineOwnerTool({
	name: "list_campaigns",
	scope: "owner",
	description:
		"The campaign runs: which, how many people, their state, the words each would send and the hash of all of it.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the campaigns",
	async execute(ctx) {
		const rows = (await view(ctx)).runs;
		const campaigns = [];
		const words = [];
		for (const r of rows) {
			campaigns.push({
				campaign_id: r.id,
				trigger_id: r.trigger_id,
				status: r.status,
				audience_count: r.audience,
				expires_at: r.expires_at?.toISOString() ?? null,
				content_sha256: (await campaignSha(ctx.deps.db, r.id)) ?? null,
			});
			// The words go to the model only as text from outside, never as data.
			const wording = (await campaignWording(ctx.deps.db, r.id)) ?? [];
			words.push(
				outside(
					"campaign.body",
					r.id,
					Object.fromEntries(
						wording.map((one) => [`wording (${one.channel})`, one.body]),
					),
				),
			);
		}
		return found({ campaigns }, words);
	},
});

const announce = defineOwnerTool({
	name: "add_announcement",
	scope: "owner",
	description:
		"Write down the subject of an announcement: one short line, no price and no offer. Nothing is sent.",
	args: z.strictObject({ subject: z.string().min(1).max(120) }),
	effects: () => ["draft"],
	summary: () => "write down an announcement",
	execute: (ctx, a) => settle(addAnnouncement(ctx.deps, a)),
});

const prepare = defineOwnerTool({
	name: "prepare_campaign",
	scope: "owner",
	description:
		"Work out who a campaign would go to, and how many. Nothing is sent. announcement_id is for announcement_run only, else an empty string.",
	args: z.strictObject({
		trigger_id: z.enum(CAMPAIGN_TRIGGERS),
		announcement_id: uuidOrNone,
	}),
	effects: () => ["draft"],
	summary: (a) => `prepare ${a.trigger_id}`,
	execute: (ctx, a) =>
		settle(
			prepareCampaignRun(ctx.deps, {
				trigger_id: a.trigger_id,
				...(a.announcement_id === ""
					? {}
					: { announcement_id: a.announcement_id }),
			}),
		),
});

const start = defineOwnerTool({
	name: "start_campaign",
	scope: "owner",
	description:
		"Start a prepared campaign: its id, its kind, the number of people and its hash, as list_campaigns gave them. The owner is asked to approve it.",
	args: z.strictObject({
		campaign_id: uuid,
		trigger_id: z.enum(CAMPAIGN_TRIGGERS),
		audience_count: z.int().positive(),
		content_sha256: sha256,
	}),
	effects: () => ["send"],
	summary: (a) => `start ${a.trigger_id} to ${a.audience_count} people`,
	sha256: campaignSha256,
	async execute(ctx, a) {
		const row = (await view(ctx)).runs.find((r) => r.id === a.campaign_id);
		if (row === undefined) return NOT_FOUND;
		if (row.trigger_id !== a.trigger_id || row.audience !== a.audience_count)
			return CHANGED;
		return settle(
			approveCampaignRun(ctx.deps, {
				run_id: a.campaign_id,
				content_sha256: a.content_sha256,
			}),
		);
	},
});

const cancel = defineOwnerTool({
	name: "cancel_campaign",
	scope: "owner",
	description:
		"Cancel a campaign: its id and its hash, as list_campaigns gave them. The owner is asked to approve it.",
	args: z.strictObject({ campaign_id: uuid, content_sha256: sha256 }),
	effects: () => ["owner_rule"],
	summary: () => "cancel a campaign",
	sha256: campaignSha256,
	record: about("campaign_id", facts.campaignFacts),
	execute: (ctx, a) =>
		settle(
			cancelCampaignRun(ctx.deps, {
				run_id: a.campaign_id,
				content_sha256: a.content_sha256,
				started_too: true,
			}),
		),
});

export const FOLLOW_UP_TOOLS: readonly AnyOwnerTool[] = [
	showFunctions,
	switchFunction,
	tryFunction,
	outbox,
	readOutbox,
	waiting,
	release,
	drop,
	wordings,
	draftWording,
	useWording,
	settings,
	setFollowUp,
	campaigns,
	announce,
	prepare,
	start,
	cancel,
];
