import type { SkillStore } from "../adapters/skills/port.js";
import { visibleJson } from "../domain/owner_agent/canonical.js";
import type {
	ApprovalView,
	AssistantSurface,
	DriverState,
	EventView,
	OwnerVoice,
	QuestionView,
	StepView,
	TaskView,
} from "../domain/owner_agent/surface.js";
import { LIVE_RUN_STATES } from "../domain/owner_agent/vocabulary.js";
import type { ServiceDeps } from "../services/deps.js";
import { decideOwnerApproval } from "../services/owner/agent_approval_decision.js";
import {
	effectiveTier,
	listApprovals,
} from "../services/owner/agent_approvals.js";
import { eventsAfter, lastEventId } from "../services/owner/agent_events.js";
import {
	answerQuestion,
	openQuestions,
} from "../services/owner/agent_questions.js";
import { getRun, listRuns, listSteps } from "../services/owner/agent_runs.js";
import { getTask, listTasks } from "../services/owner/agent_tasks.js";
import { phoneEverPaired } from "../services/owner/phone_devices.js";
import { speakContext } from "../services/owner/spoken_records.js";
import type { OwnerRunner } from "./runner.js";
import { createVoiceDesk } from "./voice_desk.js";

/**
 * The one door to the assistant for the signed-in page, the owner's terminal and the signed-in
 * voice client. The only module that can answer an approval.
 */
export interface SurfaceOptions {
	readonly deps: ServiceDeps;
	/** Absent: no model is configured, and nothing can be started. */
	readonly runner?: OwnerRunner;
	readonly off_reason?: string;
	readonly drivers: readonly DriverState[];
	readonly skills?: SkillStore;
}

export function createSurface(options: SurfaceOptions): AssistantSurface {
	const { deps, runner, skills } = options;
	const runTitle = async (id: string): Promise<string> =>
		(await getRun(deps, id))?.title ?? "An agent";

	const approvals = async (): Promise<ApprovalView[]> =>
		Promise.all(
			(await listApprovals(deps)).map(async (row) => {
				const attachment = await skillText(
					skills,
					row.action,
					row.payload_text,
				);
				return {
					id: row.id,
					run: await runTitle(row.run_id),
					summary: row.summary,
					action: row.action,
					payload: visibleJson(row.payload_text),
					payload_sha256: row.payload_sha256,
					expires_at: row.expires_at,
					...(attachment === undefined ? {} : { attachment }),
				};
			}),
		);
	const questions = async (): Promise<QuestionView[]> =>
		Promise.all(
			(await openQuestions(deps)).map(async (row) => ({
				id: row.id,
				run: await runTitle(row.runId),
				question: row.question,
			})),
		);
	const voice: OwnerVoice = createVoiceDesk({
		now: () => deps.clock.now().getTime(),
		newId: () => deps.ids.uuid(),
		// A spoken yes approves tier 0 and 1, and tier 2 only while no phone was ever paired (D-142,
		// D-146 rule 2, D-147 rule 2): an approval a yes cannot approve is not read out, so that it
		// is never asked for again and again.
		approvals: async () => {
			const rows = await listApprovals(deps);
			const voiceMax = (await phoneEverPaired(deps)) ? 1 : 2;
			return rows
				.filter((row) => effectiveTier(row) <= voiceMax)
				.map((row) => ({ ...row }));
		},
		questions: () => openQuestions(deps),
		runTitle,
		context: (payload_text) => speakContext(deps, payload_text),
		decide: async (input) =>
			(await decideOwnerApproval(deps, { ...input, via: "owner_voice" })).ok,
		answer: async (question_id, answer) =>
			(await answerQuestion(deps, { question_id, answer, via: "owner_voice" }))
				.ok,
	});

	return {
		off_reason: options.off_reason,
		drivers: options.drivers,
		voice,
		async submit(text, source, conversation_id) {
			if (runner === undefined) return { ok: false, code: "off" };
			return runner.submit(text, source, conversation_id);
		},
		async stop(task_id) {
			return (await runner?.stop(task_id)) ?? false;
		},
		endControl() {
			runner?.endControl();
		},
		async control() {
			return Promise.all(
				(runner?.control() ?? []).map(async ({ task_id, seconds_left }) => ({
					task_id,
					task: (await getTask(deps, task_id))?.request ?? "",
					seconds_left,
				})),
			);
		},
		async tasks() {
			return (await listTasks(deps, 30)).map((row) => ({
				id: row.id,
				request: row.request,
				state: row.state,
				created_at: row.created_at,
			}));
		},
		task: (id) => taskView(deps, id),
		approvals,
		questions,
		async decide(input) {
			const done = await decideOwnerApproval(deps, input);
			return done.ok ? { ok: true } : { ok: false, code: done.error.code };
		},
		async answer(input) {
			const done = await answerQuestion(deps, input);
			return done.ok ? { ok: true } : { ok: false, code: done.error.code };
		},
		async events(after_id): Promise<EventView[]> {
			return (await eventsAfter(deps, after_id)).map((row) => ({
				id: row.id,
				task_id: row.task_id,
				kind: row.kind,
				ref_id: row.ref_id,
				speak: row.speak,
			}));
		},
		last_event_id: () => lastEventId(deps),
		async close() {
			await runner?.close();
		},
	};
}

/** The whole text of a skill the owner is asked to admit. */
async function skillText(
	store: SkillStore | undefined,
	action: string,
	payload_text: string,
): Promise<string | undefined> {
	if (store === undefined || action !== "admit_skill") return undefined;
	const sha = /"content_sha256":"([0-9a-f]{64})"/.exec(payload_text)?.[1] ?? "";
	const files = await store.read(sha);
	return files === undefined
		? "The quarantined files are missing or changed. Refuse this."
		: files.map((f) => `=== ${f.path}\n${visibleLines(f.text)}`).join("\n\n");
}

const visibleLines = (text: string): string =>
	text.split("\n").map(visibleJson).join("\n");

async function taskView(
	deps: ServiceDeps,
	id: string,
): Promise<TaskView | undefined> {
	const task = await getTask(deps, id);
	if (task === undefined) return undefined;
	const runs = await listRuns(deps, id);
	const titles = new Map(runs.map((run) => [run.id, run.title]));
	const steps = (await listSteps(deps, id)).map(
		(step): StepView => ({
			run: titles.get(step.run_id) ?? "",
			kind: step.kind,
			tool: step.tool_name,
			text:
				step.kind === "tool_call"
					? JSON.stringify(step.args ?? {})
					: step.kind === "tool_result"
						? JSON.stringify(step.result ?? {}).slice(0, 4000)
						: (step.text ?? ""),
			at: step.created_at,
		}),
	);
	return {
		id: task.id,
		conversation_id: task.conversation_id,
		request: task.request,
		state: task.state,
		created_at: task.created_at,
		final_text: task.final_text,
		error_code: task.error_code,
		live: (LIVE_RUN_STATES as readonly string[]).includes(task.state),
		runs: runs.map((run) => ({
			title: run.title,
			state: run.state,
			tokens: run.tokens,
		})),
		steps,
	};
}
