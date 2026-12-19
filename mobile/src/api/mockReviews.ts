// The pretend computer's Google reviews and reports (D-167), answering like
// `src/owner/phone_api/routes_reviews.ts`: replies wait for the owner's yes in Approve, a yes posts
// only while "Post replies you approve" is on, nothing is ever posted by itself, and every figure
// is made up. Fictional reviewers and numbers only.

import { sha256Hex } from "../lib/sha";
import { ApiError } from "./client";
import type { MockConnections } from "./mockConnections";
import type { Report, ReportPeriod, ReportRow, Review, ReviewsView, WeeklyBrief } from "./reviews";
import { WEEKDAYS } from "./reviews";
import type { Approval, ApprovalAnswer, ApprovalOutcome } from "./types";

const MAX_REPLY_BYTES = 4096;
const DAY = 86_400_000;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3));

type Stored = Omit<Review, "waiting"> & { waiting: { id: string; text: string; written_by: "code" | "owner"; styled: boolean; expires_at: string } | null };

function refuse(status: number, code: string, message: string): never {
	throw new ApiError("server", code, message, status);
}

function codeReply(r: Pick<Review, "rating" | "reviewer">): string {
	const first = r.reviewer?.split(" ")[0] ?? null;
	const hi = first ? `Hi ${first},` : "Hello,";
	const body =
		r.rating !== null && r.rating <= 2
			? "I'm sorry we let you down. I'd like to put this right. Please call us so we can talk it through."
			: r.rating === 3
				? "Thank you for the honest review. We'd like to do better next time; please tell us what we could improve."
				: "Thank you for the kind words. It was a pleasure working with you.";
	return `${hi}\n\n${body}\n\nBirchline Builders`;
}

export class MockReviews {
	private readonly list: Stored[];
	private seq = 0;
	private brief: { enabled: boolean; weekday: number; at: string; last_sent_at: string | null } = {
		enabled: false,
		weekday: 1,
		at: "08:00",
		last_sent_at: null,
	};

	constructor(
		private readonly now: () => Date,
		private readonly links: MockConnections,
	) {
		const ago = (d: number) => new Date(now().getTime() - d * DAY).toISOString();
		const expires = new Date(now().getTime() + 14 * DAY).toISOString();
		const base = (id: string, reviewer: string, rating: Review["rating"], comment: string, days: number): Stored => ({
			id,
			reviewer,
			rating,
			comment,
			written_at: ago(days),
			reply: null,
			needs_you: rating !== null && rating <= 2,
			waiting: null,
		});
		const low = base("0b1e5c8a-3c1d-4a51-9a52-1f0d6a7a0001", "Marcus Bell", 2, "The crew showed up two hours late and nobody called.", 1);
		const kind = base("0b1e5c8a-3c1d-4a51-9a52-1f0d6a7a0002", "Priya Raman", 5, "They rebuilt our porch in three days. Tidy and on budget.", 3);
		const answered: Stored = {
			...base("0b1e5c8a-3c1d-4a51-9a52-1f0d6a7a0003", "Tom Okafor", 4, "Good work on the fence.", 20),
			reply: { comment: "Thanks, Tom. Enjoy the fence.", at: ago(19), state: "APPROVED" },
		};
		low.waiting = { id: "7d2f0e44-5b8a-4c1e-8f0a-2e9c3b1a0001", text: codeReply(low), written_by: "code", styled: false, expires_at: expires };
		kind.waiting = { id: "7d2f0e44-5b8a-4c1e-8f0a-2e9c3b1a0002", text: codeReply(kind), written_by: "code", styled: false, expires_at: expires };
		this.list = [low, kind, answered];
	}

	private connection() {
		const c = this.links.all().connections.find((x) => x.name === "google_business");
		const state = c?.state ?? "not_connected";
		const on = (key: string) => state === "on" && (c?.uses.some((u) => u.key === key && u.on) ?? false);
		return {
			state,
			reading: on("read_reviews"),
			can_reply: on("reply_reviews"),
			business: c?.settings.business ?? null,
			connect_command: "pnpm connect google_business",
		};
	}

	private connected(): boolean {
		return this.connection().state !== "not_connected";
	}

	private async shape(r: Stored): Promise<Review> {
		const { waiting, ...rest } = r;
		return {
			...rest,
			waiting:
				waiting === null
					? null
					: {
							approval_id: `review:${waiting.id}`,
							payload: waiting.text,
							payload_sha256: await sha256Hex(waiting.text),
							written_by: waiting.written_by,
							styled: waiting.styled,
							expires_at: waiting.expires_at,
						},
		};
	}

	private find(id: string): Stored {
		const r = this.connected() ? this.list.find((x) => x.id === id) : undefined;
		if (!r) refuse(404, "not_found", "There is no such review.");
		return r;
	}

	async view(): Promise<ReviewsView> {
		const shown = this.connected() ? this.list : [];
		const rated = shown.filter((r) => r.rating !== null);
		const total = rated.reduce((n, r) => n + (r.rating ?? 0), 0);
		return {
			connection: this.connection(),
			summary: {
				total: shown.length,
				average_tenths: rated.length === 0 ? null : Math.floor((total * 10 * 2 + rated.length) / (2 * rated.length)),
				low_waiting: shown.filter((r) => r.needs_you).length,
				replies_waiting: shown.filter((r) => r.waiting !== null).length,
				unanswered: shown.filter((r) => r.reply === null).length,
				last_read_at: shown.length > 0 ? new Date(this.now().getTime() - 3_600_000).toISOString() : null,
			},
			reviews: await Promise.all(shown.map((r) => this.shape(r))),
			can_reach_providers: true,
		};
	}

	seen(id: string): { seen: true; already: boolean } {
		const r = this.find(id);
		const already = !r.needs_you;
		r.needs_you = false;
		return { seen: true, already };
	}

	async write(id: string): Promise<{ review: Review }> {
		const r = this.find(id);
		if (r.waiting) refuse(409, "already_waiting", "A reply already waits for this review. Change it or answer it in Approve.");
		if (r.reply) refuse(409, "already_waiting", "This review has a reply already.");
		r.waiting = {
			id: this.nextId(),
			text: codeReply(r),
			written_by: "code",
			styled: false,
			expires_at: new Date(this.now().getTime() + 14 * DAY).toISOString(),
		};
		return { review: await this.shape(r) };
	}

	async reply(id: string, text: string, replacing: { approval_id: string; shown_sha256: string } | null): Promise<{ review: Review }> {
		const r = this.find(id);
		const words = text.trim();
		if (words.length === 0) refuse(422, "bad_reply", "Write a few words first.");
		if (new TextEncoder().encode(words).length > MAX_REPLY_BYTES) refuse(422, "bad_reply", "That is longer than Google allows (4096 bytes). Make it shorter.");
		if (/\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,4}/.test(words)) refuse(422, "bad_reply", "It looks like it holds a card number. Take it out.");
		if (r.waiting) {
			const matches = replacing !== null && replacing.approval_id === `review:${r.waiting.id}` && replacing.shown_sha256 === (await sha256Hex(r.waiting.text));
			if (!matches) refuse(409, "changed", "The reply changed since you saw it. Look at it again.");
		} else if (replacing !== null) {
			refuse(409, "changed", "The reply changed since you saw it. Look at it again.");
		}
		r.waiting = { id: this.nextId(), text: words, written_by: "owner", styled: false, expires_at: new Date(this.now().getTime() + 14 * DAY).toISOString() };
		return { review: await this.shape(r) };
	}

	/** The replies waiting, as `/approvals` lists them. */
	async approvals(): Promise<Approval[]> {
		if (!this.connected()) return [];
		return Promise.all(
			this.list
				.filter((r) => r.waiting !== null)
				.map(async (r) => {
					const w = r.waiting!;
					return {
						id: `review:${w.id}`,
						kind: "review",
						title: "Post this reply on Google?",
						summary: `${r.reviewer ?? "Someone"}, ${r.rating === null ? "no stars" : `${r.rating} star${r.rating === 1 ? "" : "s"}`}`,
						payload: w.text,
						payload_sha256: await sha256Hex(w.text),
						expires_at: w.expires_at,
						needs_face_id: true,
					} satisfies Approval;
				}),
		);
	}

	/** Answers a `review:` approval already checked against what was shown. */
	decide(approvalId: string, answer: ApprovalAnswer): ApprovalOutcome {
		const r = this.list.find((x) => x.waiting !== null && `review:${x.waiting.id}` === approvalId);
		if (!r?.waiting) refuse(404, "not_found", "There is no such approval.");
		if (answer === "decline") {
			r.waiting = null;
			return "declined";
		}
		if (!this.connection().can_reply) return "refused";
		r.reply = { comment: r.waiting.text, at: this.now().toISOString(), state: "PENDING" };
		r.waiting = null;
		r.needs_you = false;
		return "approved";
	}

	report(period: ReportPeriod, count?: number): Report {
		const n = count ?? (period === "week" ? 8 : 6);
		if (!Number.isSafeInteger(n) || n < 1 || n > 26) refuse(400, "bad_request", "Ask for 1 to 26 periods.");
		const now = this.now();
		const starts: Date[] = [];
		if (period === "week") {
			const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
			const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY);
			for (let i = n - 1; i >= 0; i--) starts.push(new Date(monday.getTime() - i * 7 * DAY));
		} else {
			for (let i = n - 1; i >= 0; i--) starts.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)));
		}
		const rows = starts.map((s, i): ReportRow => {
			const ends = period === "week" ? new Date(s.getTime() + 7 * DAY) : new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1));
			const k = period === "week" ? 1 : 4;
			const leads = (3 + ((i * 5) % 4)) * k;
			const est = Math.floor(leads * 0.6);
			const jobs = Math.floor(est / 2);
			const pct = (a: number, b: number) => (b === 0 ? null : Math.floor((a * 200 + b) / (2 * b)));
			const median = 20 + ((i * 17) % 50);
			return {
				key: s.toISOString().slice(0, 10),
				label:
					period === "week"
						? `Week of ${SHORT_DAYS[s.getUTCDay()]} ${s.getUTCDate()} ${SHORT_MONTHS[s.getUTCMonth()]}`
						: `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`,
				starts_at: s.toISOString(),
				ends_at: ends.toISOString(),
				partial: i === n - 1,
				calls: { answered: (9 + ((i * 7) % 6)) * k, missed: ((i * 3) % 4) * k, simulated: 0 },
				leads: {
					total: leads,
					phone: Math.ceil(leads / 2),
					website: Math.floor(leads / 4),
					email: leads - Math.ceil(leads / 2) - Math.floor(leads / 4),
					other: 0,
					sources: i === n - 1 ? [{ source: "homestars", count: 1 }] : [],
					estimate_sent: est,
					became_job: jobs,
					to_estimate_pct: pct(est, leads),
					to_job_pct: pct(jobs, leads),
				},
				estimates: { sent: est, accepted: jobs },
				money: {
					invoiced: [{ minor: (420_000 + i * 37_550) * k, currency: "CAD" }],
					paid: i % 3 === 2 ? [] : [{ minor: (310_000 + i * 21_025) * k, currency: "CAD" }],
				},
				response: { median_minutes: median, answered: Math.floor(leads / 2), waiting: i === n - 1 ? 1 : 0, words: `${median} minutes` },
			};
		});
		return { period, timezone: "America/Toronto", rows, overdue: { count: 2, sums: [{ minor: 498_000, currency: "CAD" }] }, as_of: now.toISOString() };
	}

	private briefShape(): WeeklyBrief {
		const b = this.brief;
		const day = WEEKDAYS[b.weekday] ?? "Monday";
		return {
			enabled: b.enabled,
			weekday: b.weekday,
			at: b.at,
			timezone: "America/Toronto",
			when_words: `${b.enabled ? "On" : "Off"}: ${day}s at ${b.at}, America/Toronto`,
			next_at: b.enabled ? new Date(this.now().getTime() + 3 * DAY).toISOString() : null,
			last_sent_at: b.last_sent_at,
		};
	}

	weeklyBrief(): { settings: WeeklyBrief; preview: string | null } {
		const last = this.report("week", 2).rows[0]!;
		return {
			settings: this.briefShape(),
			preview: `Your week: the ${last.label.toLowerCase()}. Calls: ${last.calls.answered} answered, ${last.calls.missed} missed. Leads: ${last.leads.total}. Estimates: ${last.estimates.sent} sent, ${last.estimates.accepted} accepted. Waiting for you: 2 replies to Google reviews, 1 low review.`,
		};
	}

	setWeeklyBrief(s: { enabled: boolean; weekday: number; at: string }): { settings: WeeklyBrief } {
		if (!Number.isSafeInteger(s.weekday) || s.weekday < 0 || s.weekday > 6) refuse(422, "bad_day", "Pick a day of the week.");
		if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.at)) refuse(422, "bad_time", "Give a time like 08:00.");
		this.brief = { ...this.brief, enabled: s.enabled, weekday: s.weekday, at: s.at };
		return { settings: this.briefShape() };
	}

	private nextId(): string {
		this.seq += 1;
		return `7d2f0e44-5b8a-4c1e-8f0a-${(0x2e9c3b1a1000 + this.seq).toString(16).padStart(12, "0")}`;
	}
}
