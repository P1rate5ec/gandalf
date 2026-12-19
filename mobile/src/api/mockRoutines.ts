// The pretend computer's routines (EXPO_PUBLIC_GANDALF_MOCK=1). Fictional, and much simpler than
// the computer's reader (src/domain/recurring/parse.ts): it knows "every day", "every weekday" and
// "every <day>" with a time, and asks about anything else, the way the computer does.

import { sha256Hex } from "../lib/sha";
import { ApiError } from "./client";
import type { Routine, RoutineProposal, RoutineRun, RoutineSchedule } from "./routines";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TZ = "America/Toronto";

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}

function timeWords(hm: string): string {
	const [h = 0, m = 0] = hm.split(":").map(Number);
	return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function when(s: RoutineSchedule): string {
	const at = `at ${timeWords(s.time)} Toronto time`;
	if (s.kind === "daily") return `Every day ${at}`;
	if (s.kind === "weekly")
		return s.days.join(",") === "1,2,3,4,5" ? `Every weekday (Monday to Friday) ${at}` : `Every ${s.days.map((d) => NAMES[d]).join(" and ")} ${at}`;
	return `On a day of every month ${at}`;
}

/** The mock's reader: a handful of shapes, and a question for the rest. */
export function mockRead(words: string): { schedule: RoutineSchedule; instruction: string } {
	const m = /^every\s+(day|weekday|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?[\s,:]+(.+)$/i.exec(
		words.trim(),
	);
	if (!m)
		refuse(422, "not_understood", "When should I do this? Say the days and the time. For example: every Monday at 8 AM, check unpaid invoices and tell me.");
	const [, day = "", hText = "", mText = "00", half, rest = ""] = m;
	let hour = Number(hText);
	if (half) hour = (hour % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
	else if (hour >= 1 && hour <= 6) refuse(422, "not_understood", `${hour} in the morning or in the afternoon? Say ${hour} AM or ${hour} PM.`);
	if (hour > 23 || Number(mText) > 59) refuse(422, "not_understood", "I couldn't read that time. Say it like 8 AM, 4:30 PM or 16:00.");
	const time = `${String(hour).padStart(2, "0")}:${mText}`;
	const d = day.toLowerCase();
	const schedule: RoutineSchedule =
		d === "day"
			? { kind: "daily", time }
			: d === "weekday"
				? { kind: "weekly", days: [1, 2, 3, 4, 5], time }
				: { kind: "weekly", days: [DAYS.indexOf(d)], time };
	return { schedule, instruction: rest.trim().replace(/[.!]+$/, "") };
}

let counter = 0;
const id = () => `00000000-0000-4000-8000-${String(700 + ++counter).padStart(12, "0")}`;

export class MockRoutines {
	private readonly list: Routine[] = [];
	private readonly runs = new Map<string, RoutineRun[]>();

	constructor(private readonly now: () => Date) {
		const at = now();
		const r: Routine = {
			id: id(),
			read_back: "Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell me.",
			instruction: "check unpaid invoices and tell me",
			schedule: { kind: "weekly", days: [1], time: "08:00" },
			timezone: TZ,
			state: "active",
			next_run_at: new Date(at.getTime() + 3 * 86_400_000).toISOString(),
			last_run_at: new Date(at.getTime() - 4 * 86_400_000).toISOString(),
			created_via: "owner_phone",
			created_at: new Date(at.getTime() - 30 * 86_400_000).toISOString(),
			last_run: null,
			attention: null,
			attention_words: null,
		};
		const run: RoutineRun = {
			id: id(),
			trigger: "schedule",
			state: "done",
			due_at: r.last_run_at as string,
			missed: 0,
			result: "Two invoices are unpaid: Ada Okafor, 1,240.00 CAD, 12 days late; Ben Ortiz, 380.00 CAD, due Friday.",
			created_at: r.last_run_at as string,
			started_at: r.last_run_at,
			finished_at: r.last_run_at,
		};
		r.last_run = run;
		this.list.push(r);
		this.runs.set(r.id, [run]);
	}

	private find(rid: string): Routine {
		const r = this.list.find((x) => x.id === rid);
		if (!r) refuse(404, "not_found", "There is no such routine.");
		return r;
	}

	all() {
		return { routines: this.list.map((r) => ({ ...r })) };
	}

	one(rid: string) {
		const r = this.find(rid);
		return { routine: { ...r }, runs: [...(this.runs.get(rid) ?? [])] };
	}

	async propose(words: string): Promise<{ proposal: RoutineProposal }> {
		if (!words.trim()) refuse(400, "bad_request", "Send the routine in words (1 to 600 characters).");
		const { schedule, instruction } = mockRead(words);
		const read_back = `${when(schedule)}: ${instruction}.`;
		return {
			proposal: {
				schedule,
				timezone: TZ,
				instruction,
				read_back,
				question: `${read_back} Save?`,
				read_back_sha256: await sha256Hex(read_back),
				first_run_at: new Date(this.now().getTime() + 86_400_000).toISOString(),
			},
		};
	}

	async save(p: RoutineProposal): Promise<{ routine: Routine }> {
		const read_back = `${when(p.schedule)}: ${p.instruction}.`;
		if ((await sha256Hex(read_back)) !== p.read_back_sha256) refuse(409, "changed", "That is not the routine you were shown. Look at it again and confirm.");
		const r: Routine = {
			id: id(),
			read_back,
			instruction: p.instruction,
			schedule: p.schedule,
			timezone: TZ,
			state: "active",
			next_run_at: p.first_run_at,
			last_run_at: null,
			created_via: "owner_phone",
			created_at: this.now().toISOString(),
			last_run: null,
			attention: null,
			attention_words: null,
		};
		this.list.push(r);
		this.runs.set(r.id, []);
		return { routine: { ...r } };
	}

	pause(rid: string) {
		const r = this.find(rid);
		if (r.state === "paused") refuse(409, "already", "It is already paused.");
		r.state = "paused";
		r.next_run_at = null;
		return { routine: { ...r } };
	}

	resume(rid: string) {
		const r = this.find(rid);
		if (r.state === "active") refuse(409, "already", "It is already on.");
		r.state = "active";
		r.next_run_at = new Date(this.now().getTime() + 86_400_000).toISOString();
		return { routine: { ...r } };
	}

	run(rid: string) {
		const r = this.find(rid);
		const list = this.runs.get(rid) ?? [];
		if (list.some((x) => x.state === "due" || x.state === "running" || x.state === "waiting_approval"))
			refuse(409, "running", "It is already running, or waiting to run. Wait for it to finish.");
		const at = this.now().toISOString();
		const run: RoutineRun = {
			id: id(),
			trigger: "run_now",
			state: "due",
			due_at: at,
			missed: 0,
			result: null,
			created_at: at,
			started_at: null,
			finished_at: null,
		};
		list.unshift(run);
		this.runs.set(rid, list);
		r.last_run = run;
		return { run, note: "Asked. The assistant on the computer runs it within a minute or so; anything it would send waits in Approve." };
	}

	remove(rid: string) {
		this.find(rid);
		const i = this.list.findIndex((x) => x.id === rid);
		this.list.splice(i, 1);
		return { deleted: true as const };
	}
}
