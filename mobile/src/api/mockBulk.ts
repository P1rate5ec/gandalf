import type { CallSummary, ContactSummary, GandalfApi, JobSummary, NeedsYou, ThreadSummary, Today } from "./types";

// Many rows for the performance measurements (D-172), on the practice computer only. A test or the
// web preview asks for N extra rows per list (`globalThis.__gandalfMockRows = 300` before the app
// loads); with no number, every answer passes through untouched. The rows are fictional and the same
// on every read, as a real computer's would be when nothing changed, so a poll that finds nothing new
// gives the screen the same words again.

declare global {
	// eslint-disable-next-line no-var
	var __gandalfMockRows: number | undefined;
}

const BASE = Date.UTC(2026, 10, 1, 14, 0, 0);
const at = (n: number) => new Date(BASE - n * 37 * 60_000).toISOString();
const NAMES = ["Avery Lund", "Bea Torres", "Cal Moreau", "Dana Iqbal", "Eli Strand", "Fay Kowal", "Gus Nnamdi", null] as const;
const name = (n: number) => NAMES[n % NAMES.length] ?? null;
const phone = (n: number) => `+1 416 555 ${String(1000 + (n % 9000)).padStart(4, "0")}`;
const WORDS = [
	"Can you come look at the back deck this week? A few boards are soft.",
	"Thanks, the cabinets look great. When is the last inspection?",
	"Is the quote still good if we start in the spring?",
	"Left a voicemail about the leak under the sink.",
];

export function bulkThreads(n: number): ThreadSummary[] {
	return Array.from({ length: n }, (_, i) => ({
		contact_id: `bulk_c_${i}`,
		name: name(i),
		phone: phone(i),
		last_channel: (["call", "sms", "email", "whatsapp", "web_chat"] as const)[i % 5]!,
		last_text: WORDS[i % WORDS.length]!,
		last_at: at(i + 10),
		unread: i % 3 === 0,
		needs_reply: i % 4 === 0,
	}));
}

export function bulkJobs(n: number): JobSummary[] {
	const stages = ["booked", "in progress", "waiting on parts", "done", "on hold"];
	return Array.from({ length: n }, (_, i) => ({
		id: `bulk_j_${i}`,
		title: `${["Deck repair", "Basement finish", "Kitchen refit", "Roof patch"][i % 4]} #${i + 1}`,
		contact: name(i),
		stage: stages[i % stages.length]!,
		next_date: i % 2 === 0 ? at(-i) : null,
		value: i % 3 === 0 ? null : { minor: 125_000 + i * 1_337, currency: "CAD" },
	}));
}

export function bulkContacts(n: number): ContactSummary[] {
	return Array.from({ length: n }, (_, i) => ({
		id: `bulk_c_${i}`,
		name: name(i),
		phone: phone(i),
		email: i % 2 ? `person${i}@example.com` : null,
		created_at: at(i * 3),
	}));
}

export function bulkCalls(n: number): CallSummary[] {
	return Array.from({ length: n }, (_, i) => ({
		id: `bulk_call_${i}`,
		started_at: at(i + 20),
		ended_at: new Date(Date.parse(at(i + 20)) + (60 + (i % 7) * 45) * 1000).toISOString(),
		direction: i % 5 === 0 ? "out" : "in",
		from: phone(i),
		contact_id: `bulk_c_${i}`,
		contact: name(i),
		urgent: i % 11 === 0,
		simulated: true,
		end_reason: null,
	}));
}

export function bulkNeeds(n: number): NeedsYou[] {
	const kinds = ["callback", "lead", "task", "estimate", "invoice"] as const;
	return Array.from({ length: n }, (_, i) => {
		const kind = kinds[i % kinds.length]!;
		return { id: `bulk_n_${i}`, kind, title: `${name(i) ?? phone(i)}: ${kind}`, detail: WORDS[i % WORDS.length]!, at: at(i), link: { tab: "inbox" } };
	});
}

/** `api` with `rows()` extra rows on the long lists; zero rows is `api` unchanged. */
export function withManyRows<T extends GandalfApi>(api: T, rows: () => number = () => globalThis.__gandalfMockRows ?? 0): T {
	const pad: Partial<Record<keyof GandalfApi, (r: unknown, n: number) => unknown>> = {
		inbox: (r, n) => ({ threads: [...(r as { threads: ThreadSummary[] }).threads, ...bulkThreads(n)] }),
		jobs: (r, n) => ({ jobs: [...(r as { jobs: JobSummary[] }).jobs, ...bulkJobs(n)] }),
		contacts: (r, n) => ({ contacts: [...(r as { contacts: ContactSummary[] }).contacts, ...bulkContacts(n)] }),
		calls: (r, n) => {
			const page = r as { calls: CallSummary[]; next_before: string | null };
			return { calls: [...page.calls, ...bulkCalls(n)], next_before: page.next_before };
		},
		today: (r, n) => {
			const d = r as Today;
			return { ...d, needs_you: [...d.needs_you, ...bulkNeeds(n)] };
		},
	};
	return new Proxy(api, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			const fill = pad[prop as keyof GandalfApi];
			if (typeof value !== "function" || !fill) return value;
			return async (...args: unknown[]) => {
				const n = Math.max(0, Math.min(5_000, Math.floor(rows())));
				const r = await value.apply(target, args);
				// A search or an older page: only the first page of the whole list is padded.
				if (n === 0 || (prop === "contacts" && args[0]) || (prop === "calls" && args[0])) return r;
				return fill(r, n);
			};
		},
	});
}
