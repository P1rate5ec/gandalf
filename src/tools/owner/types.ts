import type { z } from "zod";
import type {
	ActGuard,
	ComputerDriver,
	Shell,
	Workspace,
} from "../../adapters/computer/port.js";
import type { PhotoStore } from "../../adapters/photo_store/port.js";
import type { PracticeRunner } from "../../adapters/practice/port.js";
import type { SkillStore } from "../../adapters/skills/port.js";
import type { StockDescriber } from "../../adapters/stock_describer/port.js";
import type { OwnerEffect } from "../../domain/owner_agent/effects.js";
import type { ServiceDeps } from "../../services/deps.js";
import type { Sha256Server } from "../../services/owner/sha256_fields.js";

/** The durable identity of a tool call: its run and its place in it. */
export interface OwnerCallRef {
	readonly run_id: string;
	readonly call_key: string;
}

/** What an orchestrating tool asks of the runner. Only the runner implements it. */
export interface OwnerControl {
	dispatch(
		call: OwnerCallRef,
		assignments: readonly { specialist: string; brief: string }[],
	): Promise<OwnerToolResult>;
	ask(
		ctx: OwnerToolContext,
		question: string,
		wait: boolean,
		action?: { tool: string; args: unknown },
	): Promise<OwnerToolResult>;
	/** Every tool name a specialist may be given. */
	grantableTools(): readonly string[];
	/**
	 * The same tools with their code-written descriptions, in the same order (find_tools). A
	 * control without it has nothing to look up.
	 */
	grantableSpecs?(): readonly { name: string; description: string }[];
}

export interface OwnerToolContext {
	readonly deps: ServiceDeps;
	readonly task_id: string;
	readonly run_id: string;
	/** The durable identity of this call in its run. */
	readonly call_key: string;
	readonly signal: AbortSignal;
	readonly control: OwnerControl;
	readonly workspace?: Workspace;
	readonly shell?: Shell;
	readonly computer?: ComputerDriver;
	readonly computerKilled?: () => boolean;
	/** Set by the registry for an act the task's one yes covers: it judges that act. */
	readonly actGuard?: ActGuard;
	readonly skills?: SkillStore;
	/** The resale desk's photo folder, and who describes a photo when that is on. */
	readonly resale?: {
		readonly photos: PhotoStore;
		readonly describer?: StockDescriber;
	};
	/** The business file the settings name: where a confirmed fact is written. */
	readonly business_file?: string;
	/** Runs the practice calls in a process of their own. */
	readonly practice?: PracticeRunner;
}

/** Text someone other than the owner wrote; the registry fences it before a model sees it. */
export interface UntrustedText {
	readonly source: string;
	readonly id: string;
	readonly text: string;
	readonly max_chars?: number;
}

export interface OwnerToolResult {
	readonly status: "ok" | "refused" | "error";
	readonly code?: string;
	/** Ids, codes, counts, dates and words code wrote. Never untrusted text. */
	readonly data?: Record<string, unknown>;
	readonly untrusted?: readonly UntrustedText[];
}

/** JSON only: it becomes part of the bytes the owner approves. */
export type RecordValue =
	| string
	| number
	| boolean
	| null
	| readonly RecordValue[]
	| { readonly [name: string]: RecordValue };
export type ApprovalRecord = Readonly<Record<string, RecordValue>>;
export type Recorded =
	| { readonly ok: true; readonly record: ApprovalRecord }
	| { readonly ok: false; readonly result: OwnerToolResult };

export interface OwnerToolDefinition<Args> {
	readonly name: string;
	readonly scope: "owner";
	readonly description: string;
	readonly args: z.ZodType<Args>;
	/** Everything the call does, read from its validated arguments. */
	effects(args: Args): readonly OwnerEffect[];
	/** One line for the owner, written by code. The record is there once it has been read. */
	summary(args: Args, record?: ApprovalRecord): string;
	/**
	 * What the arguments only name, read from the records by code: the words, the amounts and
	 * the people the owner says yes to. It joins the arguments in the approved bytes, and is read
	 * again when the call runs: anything that changed refuses the old yes. A field that an
	 * argument states too has to agree with it. Names no model wrote; nothing here is masked,
	 * and nothing here goes to a model.
	 */
	record?(ctx: OwnerToolContext, args: NoInfer<Args>): Promise<Recorded>;
	/**
	 * Required for a tool with SHA256_ARG fields (sha256_fields.ts): the server's own hash now for
	 * each of them (for a list of them, the server's own hash of each element, in order), and
	 * what a hash that is not it is answered with ("changed" if not given).
	 */
	readonly sha256?: {
		server(ctx: OwnerToolContext, args: NoInfer<Args>): Promise<Sha256Server>;
		readonly changed?: OwnerToolResult;
	};
	/** Refused outright (before any approval is asked), with a code. */
	refuse?(args: Args): string | undefined;
	/** `record` is what was read and approved, for a tool that has one. */
	execute(
		ctx: OwnerToolContext,
		args: Args,
		record?: ApprovalRecord,
	): Promise<OwnerToolResult>;
}

export type AnyOwnerTool = OwnerToolDefinition<unknown>;

export function defineOwnerTool<Args>(
	definition: OwnerToolDefinition<Args>,
): AnyOwnerTool {
	return definition as unknown as AnyOwnerTool;
}
