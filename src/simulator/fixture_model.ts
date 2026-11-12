import type { LlmEvent, LlmRequest } from "../adapters/llm/port.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
} from "../adapters/llm/scripted.js";
import type { ModelStep } from "./fixture_schema.js";

const LAST_CONFIRMATION = "$last_confirmation_id";
const LAST_SAY = "$last_say";
const SLOT = /^\$slot:(\d+)$/;
const NTH_CONFIRMATION = /^\$confirmation_id:(\d+)$/;
const SEEDED_APPOINTMENT = /^\$seeded_appointment_id:(\d+)$/;

/** Values a substitution can draw on besides the model's own request. */
export interface SubstitutionContext {
	seeded_appointment_ids: readonly string[];
}

interface ToolMessageData {
	name: string;
	content: { data?: Record<string, unknown>; say?: unknown };
}

function toolResults(request: LlmRequest): ToolMessageData[] {
	const out: ToolMessageData[] = [];
	for (const message of request.messages) {
		if (message.role !== "tool") continue;
		try {
			out.push({ name: message.name, content: JSON.parse(message.content) });
		} catch {
			out.push({ name: message.name, content: {} });
		}
	}
	return out;
}

function lastConfirmationId(results: ToolMessageData[]): unknown {
	for (const result of [...results].reverse()) {
		const id = result.content.data?.confirmation_id;
		if (id !== undefined) return id;
	}
	return undefined;
}

function nthConfirmationId(results: ToolMessageData[], n: number): unknown {
	const ids = results
		.map((r) => r.content.data?.confirmation_id)
		.filter((id) => id !== undefined);
	return ids[n - 1];
}

function lastSay(results: ToolMessageData[]): string | undefined {
	for (const result of [...results].reverse()) {
		if (typeof result.content.say === "string") return result.content.say;
	}
	return undefined;
}

function slot(results: ToolMessageData[], n: number): unknown {
	const found = [...results]
		.reverse()
		.find((r) => r.name === "find_appointment_slots");
	const slots = found?.content.data?.slots;
	if (!Array.isArray(slots)) return undefined;
	const chosen = slots[n - 1] as { starts_at?: unknown } | undefined;
	return chosen?.starts_at;
}

/** Replaces the documented placeholders anywhere in a tool's args. */
export function substitute(
	value: unknown,
	request: LlmRequest,
	context: SubstitutionContext = { seeded_appointment_ids: [] },
): unknown {
	if (typeof value === "string") {
		const results = toolResults(request);
		if (value === LAST_CONFIRMATION) return lastConfirmationId(results);
		const match = SLOT.exec(value);
		if (match?.[1] !== undefined) return slot(results, Number(match[1]));
		const nth = NTH_CONFIRMATION.exec(value);
		if (nth?.[1] !== undefined)
			return nthConfirmationId(results, Number(nth[1]));
		const seeded = SEEDED_APPOINTMENT.exec(value);
		if (seeded?.[1] !== undefined)
			return context.seeded_appointment_ids[Number(seeded[1]) - 1];
		return value;
	}
	if (Array.isArray(value))
		return value.map((item) => substitute(item, request, context));
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				substitute(item, request, context),
			]),
		);
	}
	return value;
}

function eventsFor(
	step: Exclude<ModelStep, { error: string }>,
	index: number,
	context: SubstitutionContext,
) {
	return (request: LlmRequest): LlmEvent[] => {
		const events: LlmEvent[] = [];
		if (step.say !== undefined) {
			const text =
				step.say === LAST_SAY
					? (lastSay(toolResults(request)) ?? "")
					: step.say;
			for (const chunk of text.match(/\S+\s*|\s+/g) ?? [])
				events.push({ type: "text_delta", text: chunk });
		}
		(step.tools ?? []).forEach((tool, i) => {
			events.push({
				type: "tool_call",
				id: `m${index + 1}_t${i + 1}`,
				name: tool.name,
				arguments: substitute(tool.args, request, context),
			});
		});
		events.push({ type: "done" });
		return events;
	};
}

/** A ScriptedLlmClient that plays a fixture's model steps, one per model call. */
export function buildFixtureModel(
	steps: readonly ModelStep[],
	context: SubstitutionContext = { seeded_appointment_ids: [] },
): ScriptedLlmClient {
	const scripted: ScriptedStep[] = steps.map((step, index) =>
		"error" in step
			? { error: step.error }
			: { respond: eventsFor(step, index, context) },
	);
	return new ScriptedLlmClient(scripted);
}
