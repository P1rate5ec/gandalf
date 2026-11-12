import {
	appendTurn,
	latestCallerSeq,
	startCall,
} from "../../../src/services/calls.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import type {
	CallContext,
	ToolContext,
	ToolRegistry,
	ToolResult,
} from "../../../src/tools/registry.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

/** Drives the public registry the way a call session would, against a real database. */
export class CallHarness {
	private toolCalls = 0;
	private lastConfidence: number | undefined;
	private lastKind: CallContext["last_input_kind"] = "none";

	private constructor(
		readonly deps: TestDeps,
		readonly registry: ToolRegistry,
		readonly callId: string,
		readonly from: string | null,
	) {}

	static async open(
		options: {
			config?: unknown;
			from?: string | null;
			deps?: TestDeps;
			providerCallId?: string;
		} = {},
	): Promise<CallHarness> {
		const deps = options.deps ?? (await createTestDeps(options.config ?? {}));
		const from = options.from === undefined ? "+14165550101" : options.from;
		const { call } = await startCall(deps, {
			provider: "sim",
			provider_call_id: options.providerCallId ?? "call-1",
			from_e164: from,
			to_e164: null,
			is_simulated: true,
		});
		return new CallHarness(deps, createPublicToolRegistry(), call.id, from);
	}

	/** Another call on the same database. */
	async otherCall(
		providerCallId: string,
		from: string | null,
	): Promise<CallHarness> {
		return CallHarness.open({ deps: this.deps, providerCallId, from });
	}

	async callerSays(text: string, confidence?: number): Promise<void> {
		await appendTurn(this.deps, this.callId, {
			role: "caller",
			kind: "speech",
			text,
			...(confidence !== undefined ? { stt_confidence: confidence } : {}),
		});
		this.lastConfidence = confidence;
		this.lastKind = "speech";
	}

	async callerPresses(digits: string): Promise<void> {
		await appendTurn(this.deps, this.callId, {
			role: "caller",
			kind: "dtmf",
			text: digits,
		});
		this.lastConfidence = undefined;
		this.lastKind = "dtmf";
	}

	async ctx(): Promise<ToolContext> {
		const call: CallContext = {
			call_id: this.callId,
			from_e164: this.from,
			latest_caller_seq: await latestCallerSeq(this.deps, this.callId),
			last_input_kind: this.lastKind,
		};
		if (this.lastConfidence !== undefined)
			call.last_caller_confidence = this.lastConfidence;
		return { deps: this.deps, call };
	}

	async tool(
		name: string,
		args: unknown,
		toolCallId?: string,
	): Promise<ToolResult> {
		this.toolCalls++;
		return this.registry.execute(
			await this.ctx(),
			name,
			args,
			toolCallId ?? `tc-${this.toolCalls}`,
		);
	}

	async dtmf(digits: string): Promise<ToolResult> {
		await this.callerPresses(digits);
		return this.registry.confirmByDtmf(await this.ctx(), digits);
	}

	/** Propose, let the caller agree, then confirm through the model path. */
	async proposeAndConfirm(name: string, args: unknown): Promise<ToolResult> {
		const proposed = await this.tool(name, args);
		if (proposed.status !== "needs_confirmation") return proposed;
		await this.callerSays("yes, that's right");
		return this.tool("confirm_action", {
			confirmation_id: proposed.data?.confirmation_id,
		});
	}

	async saveContact(
		name = "Ana Lima",
		phone = "+1 416 555 0101",
	): Promise<void> {
		const result = await this.proposeAndConfirm("save_caller_details", {
			full_name: name,
			phone,
		});
		if (result.status !== "ok")
			throw new Error(`contact not saved: ${JSON.stringify(result)}`);
	}
}
