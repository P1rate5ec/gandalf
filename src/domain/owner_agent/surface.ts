/**
 * What a page, a terminal or a voice client may ask of the owner's assistant. Types only: the
 * admin page is given an implementation (src/owner/surface.ts) and never imports the owner side.
 */

export type ClickVia = "inspection_ui" | "owner_terminal" | "owner_phone";

export interface DriverState {
	readonly name: string;
	readonly state: "on" | "simulated" | "off";
	/** Names of switches only, never values. */
	readonly note: string;
}

export interface TaskSummary {
	readonly id: string;
	readonly request: string;
	readonly state: string;
	readonly created_at: Date;
}

export interface ApprovalView {
	readonly id: string;
	readonly run: string;
	readonly summary: string;
	readonly action: string;
	/** The exact bytes, with anything invisible shown; never cut. */
	readonly payload: string;
	readonly payload_sha256: string;
	readonly expires_at: Date;
	/** For a skill: every file's text, so that the hash is not all the owner sees. */
	readonly attachment?: string;
}

export interface QuestionView {
	readonly id: string;
	readonly run: string;
	readonly question: string;
}

export interface StepView {
	readonly run: string;
	readonly kind: string;
	readonly tool: string | null;
	readonly text: string;
	readonly at: Date;
}

export interface TaskView extends TaskSummary {
	readonly conversation_id: string;
	readonly final_text: string | null;
	readonly error_code: string | null;
	readonly live: boolean;
	readonly runs: readonly { title: string; state: string; tokens: number }[];
	readonly steps: readonly StepView[];
}

export interface EventView {
	readonly id: number;
	/** Null: a reminder or a briefing. */
	readonly task_id: string | null;
	readonly kind: string;
	readonly ref_id: string | null;
	readonly speak: string;
}

export interface SpokenRequest {
	readonly request_id: string;
	readonly kind: "approval" | "question";
	readonly ref_id: string;
	readonly speak: string;
}

export type HeardOutcome =
	| "approved"
	| "refused"
	| "answered"
	/** Not a whole-utterance yes or no: asked again. */
	| "unclear"
	/** Heard while the assistant was speaking. */
	| "ignored"
	/** Not the request being asked, used already, or too late: asked again. */
	| "stale"
	/** The approval changed, expired or was answered elsewhere. */
	| "not_decided";

export interface OwnerVoice {
	/** The oldest open request, about to be spoken. Replaces whatever was being asked. */
	next(): Promise<SpokenRequest | undefined>;
	/** The client finished playing it: the microphone counts from now. */
	spoken(request_id: string): boolean;
	heard(request_id: string, utterance: string): Promise<HeardOutcome>;
}

/** The computer is under the assistant's control: for which task, and how long. */
export interface ControlView {
	readonly task_id: string;
	readonly task: string;
	readonly seconds_left: number;
}

export interface AssistantSurface {
	readonly off_reason: string | undefined;
	readonly drivers: readonly DriverState[];
	/** Plain text in, whatever it came from. */
	submit(
		text: string,
		source: "assistant_page" | "terminal" | "voice" | "owner_phone",
		conversation_id?: string,
	): Promise<{ ok: true; task_id: string } | { ok: false; code: string }>;
	stop(task_id: string): Promise<boolean>;
	/** Ends control of the computer for every task, at once. */
	endControl(): void;
	/**
	 * Ends control of the computer here and asks every live task to stop: `stopped_here` were run
	 * by this process and are stopped now; `pending_elsewhere` are another process's (`pnpm
	 * owner:server`, or none alive) and stop at that runner's next heartbeat.
	 */
	stopEverything(): Promise<{
		stopped_here: number;
		pending_elsewhere: number;
	}>;
	control(): Promise<readonly ControlView[]>;
	tasks(): Promise<readonly TaskSummary[]>;
	task(id: string): Promise<TaskView | undefined>;
	approvals(): Promise<readonly ApprovalView[]>;
	questions(): Promise<readonly QuestionView[]>;
	decide(input: {
		approval_id: string;
		shown_sha256: string;
		answer: "approve" | "decline";
		via: ClickVia;
	}): Promise<{ ok: true } | { ok: false; code: string }>;
	answer(input: {
		question_id: string;
		answer: string;
		via: ClickVia;
	}): Promise<{ ok: true } | { ok: false; code: string }>;
	events(after_id: number): Promise<readonly EventView[]>;
	last_event_id(): Promise<number>;
	readonly voice: OwnerVoice;
	close(): Promise<void>;
}
