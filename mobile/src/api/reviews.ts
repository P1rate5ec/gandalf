// Reviews and reports (contract section "reviews", D-167). Google reviews are read on the computer;
// a reply goes out only on the owner's yes in Approve (kind `review`), by the digest of the exact
// words shown. Report figures are counted by the computer, never by the phone or a model.

import type { ConnectionState, Money } from "./types";

export type ReviewWaiting = {
	/** `review:<uuid>`: answer it with `POST /approvals/:id`. */
	approval_id: string;
	/** Exactly the words that are posted. */
	payload: string;
	payload_sha256: string;
	written_by: "code" | "owner";
	/** True when his writing style changed the code's words. */
	styled: boolean;
	expires_at: string;
};

export type ReviewReply = { comment: string; at: string | null; state: "PENDING" | "APPROVED" | "REJECTED" | null };

export type Review = {
	id: string;
	reviewer: string | null;
	rating: 1 | 2 | 3 | 4 | 5 | null;
	comment: string | null;
	written_at: string;
	reply: ReviewReply | null;
	/** 1 or 2 stars, not seen and not answered. */
	needs_you: boolean;
	waiting: ReviewWaiting | null;
};

export type ReviewsView = {
	connection: { state: ConnectionState; reading: boolean; can_reply: boolean; business: string | null; connect_command: string };
	summary: {
		total: number;
		/** 43 = 4.3 stars. */
		average_tenths: number | null;
		low_waiting: number;
		replies_waiting: number;
		unanswered: number;
		last_read_at: string | null;
	};
	/** Newest first, at most 100. */
	reviews: Review[];
	can_reach_providers: boolean;
};

export type ReportPeriod = "week" | "month";

export type ReportRow = {
	/** The period's first local day, YYYY-MM-DD. */
	key: string;
	label: string;
	starts_at: string;
	ends_at: string;
	/** The current period, counted to now. */
	partial: boolean;
	calls: { answered: number; missed: number; simulated: number };
	leads: {
		total: number;
		phone: number;
		website: number;
		email: number;
		other: number;
		/** D-187: email-borne leads by marketplace or website form; older servers omit it. */
		sources?: { source: string; count: number }[];
		estimate_sent: number;
		became_job: number;
		to_estimate_pct: number | null;
		to_job_pct: number | null;
	};
	estimates: { sent: number; accepted: number };
	/** One entry per currency; empty when none. */
	money: { invoiced: Money[]; paid: Money[] };
	response: { median_minutes: number | null; answered: number; waiting: number; words: string | null };
};

export type Report = {
	period: ReportPeriod;
	timezone: string;
	/** Oldest first. */
	rows: ReportRow[];
	overdue: { count: number; sums: Money[] };
	as_of: string;
};

export type WeeklyBrief = {
	enabled: boolean;
	/** 0 is Sunday. */
	weekday: number;
	/** "HH:MM", business time. */
	at: string;
	timezone: string;
	when_words: string;
	next_at: string | null;
	last_sent_at: string | null;
};

export type ReviewsApi = {
	reviews(): Promise<ReviewsView>;
	reviewSeen(id: string): Promise<{ seen: true; already: boolean }>;
	/** Asks the computer to write a reply for his yes (`409 already_waiting` when one waits). */
	writeReview(id: string): Promise<{ review: Review }>;
	/** His own words; `replacing` is the waiting reply he saw, by its id and the digest of what was shown. */
	replyReview(id: string, text: string, replacing: { approval_id: string; shown_sha256: string } | null): Promise<{ review: Review }>;
	reports(period: ReportPeriod, count?: number): Promise<Report>;
	weeklyBrief(): Promise<{ settings: WeeklyBrief; preview: string | null }>;
	setWeeklyBrief(s: { enabled: boolean; weekday: number; at: string }): Promise<{ settings: WeeklyBrief }>;
};

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
