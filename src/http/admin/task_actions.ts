import { z } from "zod";
import { isUuid, type ServiceDeps } from "../../services/deps.js";
import type { ActResult } from "../../services/office/act_common.js";
import {
	clearHoldMessage,
	stopMessagesTo,
} from "../../services/office/holds.js";
import { type StepTo, stepLead } from "../../services/office/lead_steps.js";
import {
	addTask,
	cancelTask,
	finishTask,
	SETTLE_FIRST,
	URGENT_ELSEWHERE,
} from "../../services/office/task_acts.js";
import {
	closeUrgent,
	type UrgentRef,
} from "../../services/office/urgent_close.js";
import { hasRepeatedField } from "./form_body.js";

/*
 * The answers of the tasks and leads pages (F-03a): which fields each form sends (strict: a
 * field missing, added or sent twice is refused), which service answers, and which page says what
 * came of it. Nothing is decided here; no address of a form is followed (`from` names one of three
 * pages).
 */

export const CHANGED = "This changed since you saw it. Look again.";
export const INCOMPLETE = "The form was not complete. Look again.";

/** Where an answer goes back to. */
const BACK = { home: "/", tasks: "/tasks", leads: "/leads" } as const;
const from = z.enum(["home", "tasks", "leads"]);
/** The moment the row was shown, in milliseconds: 13 digits. */
const seen = z
	.string()
	.regex(/^\d{13}$/)
	.transform(Number);
const STEPS = [
	"new",
	"contacted",
	"qualified",
	"estimate_scheduled",
	"won",
	"lost",
] as const satisfies readonly StepTo[];

/** A page shown again, with this over it. */
export type Where =
	| { readonly page: "tasks" | "leads" }
	| { readonly page: "urgent"; readonly ref: UrgentRef }
	| { readonly page: "hold"; readonly task_id: string };

export type Outcome =
	| { readonly said: "moved"; readonly back: string }
	| { readonly said: "incomplete" }
	| { readonly said: "missing" }
	| {
			readonly said: "show";
			readonly status: 409 | 422;
			readonly notice: string;
			readonly where: Where;
	  };

const INCOMPLETE_OUTCOME: Outcome = { said: "incomplete" };
const MISSING: Outcome = { said: "missing" };
const show = (status: 409 | 422, notice: string, where: Where): Outcome => ({
	said: "show",
	status,
	notice,
	where,
});
const TASKS: Where = { page: "tasks" };
const LEADS: Where = { page: "leads" };

/** The fields of a form, or undefined when they are not exactly these. */
function fieldsOf<S extends z.ZodType>(
	schema: S,
	body: unknown,
): z.output<S> | undefined {
	if (hasRepeatedField(body)) return undefined;
	const parsed = schema.safeParse(body ?? {});
	return parsed.success ? parsed.data : undefined;
}

const ALREADY: Readonly<Record<string, string>> = {
	done: "Already done.",
	cancelled: "Already cancelled.",
	closed: "Already closed.",
	added: "Already added.",
	cleared: "Already settled.",
};

/** What a refusal shows, where a page of the row can be shown again. */
function refusal(
	result: ActResult<unknown>,
	where: Where,
	already: (state: string) => string,
): Outcome | undefined {
	if (result.ok) return undefined;
	const { error } = result;
	switch (error.code) {
		case "not_found":
			return MISSING;
		case "already":
			return show(409, already(error.state), TASKS);
		case "stale":
			return show(409, CHANGED, where);
		case "not_allowed":
			return show(422, error.message, where);
	}
}

const onTask = z.strictObject({ seen, from });

/** Done or Cancel of a task. An urgent task is shown its own page; a hold, its own. */
export async function answerTask(
	services: ServiceDeps,
	id: string,
	answer: string,
	body: unknown,
): Promise<Outcome> {
	const act =
		answer === "done" ? finishTask : answer === "cancel" ? cancelTask : null;
	if (act === null) return MISSING;
	const fields = fieldsOf(onTask, body);
	if (fields === undefined || !isUuid(id)) return INCOMPLETE_OUTCOME;
	const result = await act(services, { task_id: id, seen_ms: fields.seen });
	if (result.ok) return { said: "moved", back: BACK[fields.from] };
	if (result.error.code === "not_allowed") {
		if (result.error.message === URGENT_ELSEWHERE)
			return show(409, URGENT_ELSEWHERE, {
				page: "urgent",
				ref: { kind: "task", id },
			});
		if (result.error.message === SETTLE_FIRST)
			return show(409, SETTLE_FIRST, { page: "hold", task_id: id });
	}
	return (
		refusal(result, TASKS, (state) => ALREADY[state] ?? "Already answered.") ??
		MISSING
	);
}

const onAdd = z.strictObject({
	form_id: z.uuid(),
	kind: z.enum(["callback", "follow_up"]),
	title: z.string().max(400),
	body: z.string().max(2000),
	due_on: z.union([z.literal(""), z.iso.date()]),
});

export async function answerAdd(
	services: ServiceDeps,
	body: unknown,
): Promise<Outcome> {
	const fields = fieldsOf(onAdd, body);
	if (fields === undefined) return INCOMPLETE_OUTCOME;
	const result = await addTask(services, fields);
	if (result.ok) return { said: "moved", back: BACK.tasks };
	return (
		refusal(result, TASKS, (state) => ALREADY[state] ?? "Already added.") ??
		MISSING
	);
}

export async function answerClose(
	services: ServiceDeps,
	kind: string,
	id: string,
	body: unknown,
): Promise<Outcome> {
	if (kind !== "task" && kind !== "alert") return MISSING;
	const fields = fieldsOf(onTask, body);
	if (fields === undefined || !isUuid(id)) return INCOMPLETE_OUTCOME;
	const ref: UrgentRef = { kind, id };
	const result = await closeUrgent(services, { ref, seen_ms: fields.seen });
	if (result.ok) return { said: "moved", back: BACK[fields.from] };
	return (
		refusal(result, { page: "urgent", ref }, () => "Already closed.") ?? MISSING
	);
}

const onClear = z.strictObject({ seen, message_id: z.uuid() });
const onStop = z.strictObject({ seen, channel: z.enum(["sms", "email"]) });

export async function answerHold(
	services: ServiceDeps,
	id: string,
	answer: string,
	body: unknown,
): Promise<Outcome> {
	if (answer !== "clear" && answer !== "stop") return MISSING;
	if (!isUuid(id)) return INCOMPLETE_OUTCOME;
	let result: ActResult<unknown>;
	if (answer === "clear") {
		const fields = fieldsOf(onClear, body);
		if (fields === undefined) return INCOMPLETE_OUTCOME;
		result = await clearHoldMessage(services, {
			task_id: id,
			seen_ms: fields.seen,
			message_id: fields.message_id,
		});
	} else {
		const fields = fieldsOf(onStop, body);
		if (fields === undefined) return INCOMPLETE_OUTCOME;
		result = await stopMessagesTo(services, {
			task_id: id,
			seen_ms: fields.seen,
			channel: fields.channel,
		});
	}
	if (result.ok) return { said: "moved", back: BACK.tasks };
	return (
		refusal(
			result,
			{ page: "hold", task_id: id },
			(state) =>
				ALREADY[state === "done" ? "cleared" : state] ?? "Already settled.",
		) ?? MISSING
	);
}

const onStep = z.strictObject({ to: z.enum(STEPS), seen, from });

export async function answerStep(
	services: ServiceDeps,
	id: string,
	body: unknown,
): Promise<Outcome> {
	const fields = fieldsOf(onStep, body);
	if (fields === undefined || !isUuid(id)) return INCOMPLETE_OUTCOME;
	const result = await stepLead(services, {
		lead_id: id,
		to: fields.to,
		seen_ms: fields.seen,
	});
	if (result.ok) return { said: "moved", back: BACK[fields.from] };
	if (result.error.code === "already")
		return show(409, "Already moved.", LEADS);
	return refusal(result, LEADS, () => "Already moved.") ?? MISSING;
}
