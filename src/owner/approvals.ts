import { isApprovalExpired } from "../domain/approvals/states.js";
import { VERDICT_WORDS } from "../domain/computer_use/act_judge.js";
import {
	type ApprovalTier,
	tierForAsk,
} from "../domain/owner_agent/approval_tiers.js";
import { canonicalJson } from "../domain/owner_agent/canonical.js";
import { speakRequest } from "../domain/owner_agent/spoken.js";
import {
	getApproval,
	listApprovals,
	proposeApproval,
} from "../services/owner/agent_approvals.js";
import { recordEvent } from "../services/owner/agent_events.js";
import {
	appendStep,
	type RunRow,
	setRunState,
} from "../services/owner/agent_runs.js";
import { getTask } from "../services/owner/agent_tasks.js";
import { speakContext } from "../services/owner/spoken_records.js";
import {
	CONTROL_ACTION,
	CONTROL_MINUTES,
	CONTROL_SUMMARY,
} from "../tools/owner/computer_grants.js";
import type { PreparedCall } from "../tools/owner/registry.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
} from "../tools/owner/types.js";
import { pause, type TaskHost, throwIfHalted } from "./types.js";

/** How a gated call waits for the owner. Nothing here approves; it asks, waits and reads. */

export const INTERRUPTED: OwnerToolResult = {
	status: "error",
	code: "interrupted_may_have_run",
};

export interface Answered {
	approval_id?: string;
	result?: OwnerToolResult;
	waited_ms: number;
}

/**
 * Waits for the owner's approval of exactly these bytes, at `tier` when the act needs more than
 * the tool's own (D-146 rule 1). No answer is never a yes.
 */
export async function approval(
	host: TaskHost,
	run: RunRow,
	call_key: string,
	call: Pick<PreparedCall, "name" | "payload_text" | "summary"> & {
		readonly tier?: ApprovalTier;
	},
): Promise<Answered> {
	const { deps } = host;
	const proposed = await proposeApproval(deps, {
		task_id: host.task_id,
		run_id: run.id,
		tool_call_id: call_key,
		action: call.name,
		...(call.tier === undefined ? {} : { tier: call.tier }),
		payload_text: call.payload_text,
		summary: call.summary,
	});
	if (!proposed.ok)
		return {
			result: { status: "refused", code: proposed.error.code },
			waited_ms: 0,
		};
	const { approval_id } = proposed.value;
	if (proposed.value.created) {
		await appendStep(deps, run, {
			kind: "approval",
			tool_name: call.name,
			tool_call_id: call_key,
			text: call.summary,
		});
		await recordEvent(deps.db, deps, {
			task_id: host.task_id,
			run_id: run.id,
			kind: "approval_requested",
			ref_id: approval_id,
			speak: speakRequest(
				run.title,
				{
					action: call.name,
					summary: call.summary,
					payload_text: call.payload_text,
				},
				await speakContext(deps, call.payload_text),
			),
		});
	}
	const began = performance.now();
	const waited = () => performance.now() - began;
	await setRunState(deps, run.id, "waiting_approval");
	for (;;) {
		throwIfHalted(host.signal);
		const row = await getApproval(deps, approval_id);
		const expired =
			row === undefined ||
			row.state === "expired" ||
			isApprovalExpired(row.expires_at, deps.clock.now());
		if (row !== undefined && row.executed_at !== null) {
			await setRunState(deps, run.id, "running");
			return { result: INTERRUPTED, waited_ms: waited() };
		}
		if (expired || row.state !== "open") {
			await setRunState(deps, run.id, "running");
			if (!expired && row.state === "approved")
				return { approval_id, waited_ms: waited() };
			return {
				result: {
					status: "refused",
					code: expired ? "approval_expired" : "owner_refused",
				},
				waited_ms: waited(),
			};
		}
		await pause(host.poll_ms, host.signal);
	}
}

/** A gated call that is not the computer's: the exact bytes, each time. */
export async function gatedCall(
	host: TaskHost,
	run: RunRow,
	ctx: OwnerToolContext,
	call: PreparedCall,
): Promise<{ result: OwnerToolResult; waited_ms: number }> {
	// Already used before a restart: what it changed must not be read as a changed record.
	const asked = (await listApprovals(host.deps, host.task_id)).find(
		(row) => row.run_id === run.id && row.tool_call_id === ctx.call_key,
	);
	if (asked !== undefined && asked.executed_at !== null)
		return { result: INTERRUPTED, waited_ms: 0 };
	const bound = await host.registry.bind(ctx, call);
	if (!bound.ok) return { result: bound.result, waited_ms: 0 };
	const answer = await approval(host, run, ctx.call_key, bound.call);
	const result =
		answer.result ??
		(await host.registry.execute(ctx, bound.call, answer.approval_id));
	return { result, waited_ms: answer.waited_ms };
}

/**
 * A call the task's one yes may cover. The registry judges it when it runs; what it will not
 * run by itself is asked exactly, as any other gated call.
 */
export async function controlCall(
	host: TaskHost,
	run: RunRow,
	ctx: OwnerToolContext,
	call: PreparedCall,
	cut_off: boolean,
): Promise<{ result: OwnerToolResult; waited_ms: number }> {
	if (cut_off) {
		const asked = (await listApprovals(host.deps, host.task_id)).some(
			(row) => row.run_id === run.id && row.tool_call_id === ctx.call_key,
		);
		// Asked exactly before the restart: that answer stands. Otherwise it may have run.
		return asked
			? gatedCall(host, run, ctx, call)
			: { result: INTERRUPTED, waited_ms: 0 };
	}
	let waited_ms = 0;
	for (let tries = 0; tries < 3; tries++) {
		const result = await host.registry.executeUnderGrant(ctx, call);
		throwIfHalted(host.signal);
		if (result.code === "no_grant") {
			const asked = await askControl(host, run, ctx);
			waited_ms += asked.waited_ms;
			if (asked.result !== undefined)
				return { result: asked.result, waited_ms };
			continue;
		}
		const why = /^ask_(\w+)$/.exec(result.code ?? "")?.[1];
		if (why === undefined) return { result, waited_ms };
		const words =
			VERDICT_WORDS[why as keyof typeof VERDICT_WORDS] ?? VERDICT_WORDS.unknown;
		// Asked at the act's own tier (D-146 rule 1): spend, send, delete, permission are tier 2.
		const exact = await approval(host, run, ctx.call_key, {
			...call,
			tier: tierForAsk(call.name, why),
			summary: `${call.summary}; ${words}`,
		});
		return {
			result:
				exact.result ??
				(await host.registry.execute(ctx, call, exact.approval_id)),
			waited_ms: waited_ms + exact.waited_ms,
		};
	}
	return { result: { status: "refused", code: "no_grant" }, waited_ms };
}

const REFUSED: OwnerToolResult = { status: "refused", code: "owner_refused" };

/** The one yes: the owner's own words for the task, and the time limit. Asked once at a time. */
async function askControl(
	host: TaskHost,
	run: RunRow,
	ctx: OwnerToolContext,
): Promise<{ result?: OwnerToolResult; waited_ms: number }> {
	const began = performance.now();
	const busy = host.asking_control.get(host.task_id);
	if (busy !== undefined) {
		await busy.catch(() => undefined);
		throwIfHalted(host.signal);
		return { waited_ms: performance.now() - began };
	}
	if (host.registry.controlDeclined(host.task_id))
		return { result: REFUSED, waited_ms: 0 };
	const ask = async (): Promise<OwnerToolResult | undefined> => {
		const task = await getTask(host.deps, host.task_id);
		const payload_text = canonicalJson({
			task: (task?.request ?? "").slice(0, 1000),
			minutes: CONTROL_MINUTES,
		});
		const answer = await approval(host, run, host.registry.nextControlKey(), {
			name: CONTROL_ACTION,
			summary: CONTROL_SUMMARY,
			payload_text,
		});
		if (answer.result?.code === "owner_refused")
			host.registry.declineControl(host.task_id);
		if (answer.approval_id === undefined) return answer.result ?? REFUSED;
		return host.registry.openControl(ctx, answer.approval_id, payload_text);
	};
	const asking = ask();
	host.asking_control.set(host.task_id, asking);
	try {
		const result = await asking;
		return {
			...(result === undefined ? {} : { result }),
			waited_ms: performance.now() - began,
		};
	} finally {
		host.asking_control.delete(host.task_id);
	}
}
