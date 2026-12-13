// Routines (contract section "recurring", D-156): said once, run on a schedule by the computer.
// The phone never parses a schedule: it sends the owner's sentence and shows the computer's
// read-back to confirm.

export type RoutineSchedule =
	| { kind: "daily"; time: string }
	| { kind: "weekly"; days: number[]; time: string }
	| { kind: "monthly_day"; day: number; time: string }
	| { kind: "monthly_last_day"; time: string }
	| { kind: "monthly_weekday"; nth: "first" | "second" | "third" | "fourth" | "last"; weekday: number; time: string };

export type RoutineRunState = "due" | "running" | "waiting_approval" | "done" | "failed" | "stopped" | "cancelled";

export type RoutineRun = {
	id: string;
	trigger: "schedule" | "run_now";
	state: RoutineRunState;
	due_at: string;
	/** Scheduled runs folded into this one (the computer was off). */
	missed: number;
	result: string | null;
	created_at: string;
	started_at: string | null;
	finished_at: string | null;
};

export type Routine = {
	id: string;
	read_back: string;
	instruction: string;
	schedule: RoutineSchedule;
	timezone: string;
	state: "active" | "paused";
	next_run_at: string | null;
	last_run_at: string | null;
	created_via: "owner_phone" | "assistant" | "inspection_ui";
	created_at: string;
	last_run: RoutineRun | null;
	attention: null | "clock_not_running" | "assistant_not_running";
	attention_words: string | null;
};

export type RoutineProposal = {
	schedule: RoutineSchedule;
	timezone: string;
	instruction: string;
	read_back: string;
	/** The read-back and "Save?". */
	question: string;
	read_back_sha256: string;
	first_run_at: string;
};

export type RoutinesApi = {
	routines(): Promise<{ routines: Routine[] }>;
	routine(id: string): Promise<{ routine: Routine; runs: RoutineRun[] }>;
	/** `422 not_understood`: the error's message is the one question to show. */
	proposeRoutine(words: string): Promise<{ proposal: RoutineProposal }>;
	/** Sends back exactly what was proposed and shown. */
	saveRoutine(p: RoutineProposal): Promise<{ routine: Routine }>;
	pauseRoutine(id: string): Promise<{ routine: Routine }>;
	resumeRoutine(id: string): Promise<{ routine: Routine }>;
	runRoutine(id: string): Promise<{ run: RoutineRun; note: string }>;
	deleteRoutine(id: string): Promise<{ deleted: true }>;
};

/** A run's state in plain words. */
export const RUN_WORDS: Record<RoutineRunState, string> = {
	due: "Waiting to run",
	running: "Running",
	waiting_approval: "Waiting for you in Approve",
	done: "Done",
	failed: "Couldn't finish",
	stopped: "Stopped",
	cancelled: "Called off",
};
