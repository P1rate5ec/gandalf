import { and, count, desc, eq, isNotNull } from "drizzle-orm";
import { contacts, followUpQueue, inboundMessages } from "../../db/schema.js";
import {
	STARTER_TEMPLATES,
	type TemplateProblem,
	templateProblems,
} from "../../domain/automations/run/templates.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { optOutOf } from "../delivery/people.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { loadContext, templateFor } from "../follow_ups/context.js";
import { recipientsOf } from "../follow_ups/drafts.js";
import { setSetting, setSwitch } from "../follow_ups/owner_switches.js";
import {
	approveTemplate,
	createTemplateDraft,
} from "../follow_ups/owner_templates.js";
import { draftMessage } from "./crm_acts.js";

/*
 * OWNER ONLY (D-165). Missed-call text-back as the owner sets it on his phone, over the follow-up
 * engine's function 1 (src/services/follow_ups/builders_calls.ts): its switch (off until he turns
 * it on), the words (an approved template; saving his words is his approval of them), and whether
 * each text waits for his yes (the default) or goes by itself. Either way the engine keeps quiet
 * hours, STOP, consent, one text per number per day, and sends only into the simulated outbox or
 * through the delivery worker when its own settings are on. And a reply by text from a thread.
 */

export const TEXT_BACK_FUNCTION = 1;
export const TEXT_BACK_SWITCH = "automations.f01_missed_call_text_back.enabled";
export type TextBackSending = "owner_approves_each" | "automatic";

export interface TextBackBlocker {
	readonly code:
		| "switch_off"
		| "no_words"
		| "wait_not_set"
		| "quiet_hours_not_set"
		| "business_name_not_set"
		| "switches_unreadable";
	readonly words: string;
}

export interface TextBackView {
	readonly on: boolean;
	readonly sending: TextBackSending;
	readonly words: {
		readonly body: string;
		readonly version: number;
	} | null;
	readonly starter: string;
	readonly wait_minutes: number | null;
	readonly quiet_hours: { readonly start: string; readonly end: string } | null;
	/** Text-backs that wait for his yes now (they are in Approve). */
	readonly waiting: number;
	/** Why nothing would go now, in plain words; empty when it can. */
	readonly blockers: readonly TextBackBlocker[];
}

const BLOCKER_WORDS: Readonly<Record<TextBackBlocker["code"], string>> = {
	switch_off: "Missed-call text-back is off.",
	no_words: "No text-back words are saved yet.",
	wait_not_set:
		"How many minutes after a missed call to text is not set (on the computer).",
	quiet_hours_not_set: "Quiet hours are not set (on the computer).",
	business_name_not_set: "The business name is not set.",
	switches_unreadable: "The computer could not read its switches.",
};

export async function textBackView(deps: ServiceDeps): Promise<TextBackView> {
	const ctx = await loadContext(deps, deps.clock.now());
	const on = ctx.switches[TEXT_BACK_SWITCH] === true;
	const template = templateFor(ctx, "missed_call", "sms");
	const [waiting] = await deps.db
		.select({ n: count() })
		.from(followUpQueue)
		.where(
			and(
				eq(followUpQueue.triggerId, "missed_call"),
				eq(followUpQueue.state, "pending_approval"),
			),
		);
	const codes: TextBackBlocker["code"][] = [];
	if (!ctx.switches_readable) codes.push("switches_unreadable");
	else if (!on) codes.push("switch_off");
	if (template === undefined) codes.push("no_words");
	if (ctx.settings.missed_call_wait_minutes === undefined)
		codes.push("wait_not_set");
	if (ctx.settings.quiet_hours === undefined) codes.push("quiet_hours_not_set");
	if (ctx.business_name === null || ctx.business_name.trim() === "")
		codes.push("business_name_not_set");
	return {
		on,
		sending:
			ctx.settings.missed_call_text_back_sending === "automatic"
				? "automatic"
				: "owner_approves_each",
		words:
			template === undefined
				? null
				: { body: template.body, version: template.version },
		starter: STARTER_TEMPLATES.missed_call,
		wait_minutes: ctx.settings.missed_call_wait_minutes ?? null,
		quiet_hours:
			ctx.settings.quiet_hours === undefined
				? null
				: { ...ctx.settings.quiet_hours },
		waiting: waiting?.n ?? 0,
		blockers: codes.map((code) => ({ code, words: BLOCKER_WORDS[code] })),
	};
}

const PROBLEM_WORDS: Readonly<Record<TemplateProblem, string>> = {
	unknown_trigger: "this message has no words of its own",
	empty: "write the words",
	too_long: "it is too long (480 characters at most)",
	malformed_placeholder: "a {{...}} is not written right",
	fact_not_available:
		"it names something the text can't fill in (only {{business_name}} and {{booking_link}})",
	business_name_missing: "it must name the business with {{business_name}}",
	stop_wording_missing: "it must say how to stop, with the word STOP",
	money_wording: "it can't mention money, prices or discounts",
};

export type TextBackRefusal =
	| { code: "bad_words"; words: string; problems: TemplateProblem[] }
	| { code: "not_saved"; words: string };

/** Saves his words and approves them: what he saved is what goes. */
export async function saveTextBackWords(
	deps: ServiceDeps,
	body: string,
): Promise<Result<TextBackView, TextBackRefusal>> {
	const words = body.trim();
	const problems = templateProblems("missed_call", words);
	if (problems.length > 0)
		return err({
			code: "bad_words",
			problems,
			words: `The words can't be used: ${problems.map((p) => PROBLEM_WORDS[p]).join("; ")}.`,
		});
	const drafted = await createTemplateDraft(deps, {
		trigger_id: "missed_call",
		channel: "sms",
		body: words,
	});
	if (!drafted.ok)
		return err({ code: "not_saved", words: drafted.error.message });
	const approved = await approveTemplate(deps, {
		template_id: drafted.value.template_id,
	});
	if (!approved.ok)
		return err({ code: "not_saved", words: approved.error.message });
	return ok(await textBackView(deps));
}

/** The switch and the way it sends. Unset fields are left as they are. */
export async function setTextBack(
	deps: ServiceDeps,
	input: { on?: boolean; sending?: TextBackSending },
): Promise<TextBackView> {
	if (input.on !== undefined)
		await setSwitch(deps, {
			function_number: TEXT_BACK_FUNCTION,
			enabled: input.on,
		});
	if (input.sending !== undefined)
		await setSetting(deps, {
			key: "missed_call_text_back_sending",
			value: input.sending,
		});
	return textBackView(deps);
}

export type ReplyRefusal =
	| { code: "not_found" }
	| { code: "no_number" }
	| { code: "nothing_to_reply_to" }
	| { code: "opted_out" }
	| { code: "opt_out_unknown" };

/**
 * A reply by text to a customer's last text, from the thread. It is a draft like any message he
 * writes (it waits in Approve and goes only when he approves those words). Refused when the number
 * said STOP, or when that cannot be read (fail closed).
 */
export async function replyByText(
	deps: ServiceDeps,
	input: { contact_id: string; body: string; idempotency_key: string },
): Promise<
	Result<
		{ message_id: string; body: string; in_reply_to: string },
		ReplyRefusal
	>
> {
	if (!isUuid(input.contact_id)) return err({ code: "not_found" });
	const [person] = await deps.db
		.select({
			id: contacts.id,
			phone: contacts.phoneE164,
			deleted: contacts.deletedAt,
		})
		.from(contacts)
		.where(eq(contacts.id, input.contact_id));
	if (person === undefined || person.deleted !== null)
		return err({ code: "not_found" });
	if (person.phone === null) return err({ code: "no_number" });
	const [last] = await deps.db
		.select({ id: inboundMessages.id })
		.from(inboundMessages)
		.where(
			and(
				eq(inboundMessages.contactId, person.id),
				eq(inboundMessages.channel, "sms"),
				isNotNull(inboundMessages.fromNormal),
			),
		)
		.orderBy(desc(inboundMessages.receivedAt))
		.limit(1);
	if (last === undefined) return err({ code: "nothing_to_reply_to" });
	const ctx = await loadContext(deps, deps.clock.now());
	const recipient = (await recipientsOf(ctx, [person.id])).get(person.id);
	let stopped: "no" | "yes" | "uncertain";
	try {
		stopped =
			recipient === undefined
				? "uncertain"
				: await optOutOf(ctx, recipient, "sms", person.phone);
	} catch {
		stopped = "uncertain";
	}
	if (stopped === "yes") return err({ code: "opted_out" });
	if (stopped === "uncertain") return err({ code: "opt_out_unknown" });
	const made = await draftMessage(deps, {
		contact_id: person.id,
		channel: "sms",
		body: input.body,
		idempotency_key: input.idempotency_key,
		style: false,
	});
	if (!made.ok)
		return err(
			made.error.code === "not_found"
				? { code: "not_found" }
				: { code: "no_number" },
		);
	return ok({ ...made.value, in_reply_to: last.id });
}
