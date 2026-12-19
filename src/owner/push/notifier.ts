import {
	MAX_PUSH_BATCH,
	MAX_RECEIPT_IDS,
	type PushMessage,
	type PushSender,
	PushUnavailable,
} from "../../adapters/push/port.js";
import type { EventView } from "../../domain/owner_agent/surface.js";
import {
	type ActiveToken,
	activeTokens,
	dropToken,
	markNoticed,
	noticedKeys,
	pruneNoticed,
	receiptsDue,
	recordMessage,
	sentSince,
	settleMessage,
} from "../../services/owner/phone_push.js";
import { settlePaymentEvents } from "../../services/payments/settle.js";
import type { ApprovalSources } from "../phone_api/approvals.js";
import {
	eventSignals,
	openSignals,
	PUSH_TITLE,
	type Signal,
	TEST_WORDS,
	wordsFor,
} from "./signals.js";

/*
 * OWNER ONLY (D-158). "It texts you first": on each beat, what is new for each phone whose owner
 * turned alerts on is pushed once, in fixed words (signals.ts), within a rate limit; receipts are
 * read about fifteen minutes later and a token the push service calls dead is dropped.
 *
 * Off by default: `pnpm phone:api` builds a notifier only when PHONE_PUSH=expo. Nothing here
 * speaks to a vendor; the sender is a port (src/adapters/push).
 */

/** A normal push at most this often per phone; several new things in between go as one. */
export const MIN_GAP_MS = 2 * 60_000;
/** An urgent push at most this often per phone. */
export const URGENT_MIN_GAP_MS = 15_000;
/** At most this many pushes per phone per hour, and of them this many urgent ones. */
export const HOURLY_CAP = 12;
export const URGENT_HOURLY_CAP = 30;
/** A test push at most once a minute. */
export const TEST_GAP_MS = 60_000;
/** Receipts are read this long after sending (the push service's advice), and given up after a day. */
export const RECEIPT_AFTER_MS = 15 * 60_000;
export const RECEIPT_GIVE_UP_MS = 24 * 3_600_000;
/** How often receipts are looked for. */
export const RECEIPT_EVERY_MS = 5 * 60_000;
/** An event not yet pushed (rate limit) is kept this long, then dropped. */
export const EVENT_KEEP_MS = 6 * 3_600_000;
/** Told things are forgotten after this long, unless still open. */
export const NOTICED_KEEP_MS = 90 * 24 * 3_600_000;
/** After a failed request, wait this long, doubling to the most. */
export const BACKOFF_FIRST_MS = 30_000;
export const BACKOFF_MOST_MS = 10 * 60_000;
/** How long the push service keeps trying a phone that is off. */
export const TTL_URGENT_S = 6 * 3_600;
export const TTL_NORMAL_S = 24 * 3_600;
export const COLLAPSE_ID = "gandalf-needs-you";
/** The most events read in one beat. */
const EVENTS_PER_BEAT = 200;

export interface TickReport {
	readonly sent: number;
	readonly held: number;
	readonly dropped: number;
	readonly skipped?: "backoff" | "unavailable";
}

export interface NotifierOptions {
	readonly sources: ApprovalSources;
	readonly sender: PushSender;
	/** Errors by code only (never a token, a body or a message). */
	readonly logger?: {
		warn(fields: Record<string, unknown>, message: string): void;
	};
}

/**
 * Everything already open when a phone turns alerts on counts as told (the app shows it): only what
 * comes after is pushed (what opens while sending is off goes as one push when it is turned on).
 */
export async function baselineNoticed(
	sources: ApprovalSources,
	device_id: string,
): Promise<void> {
	const open = await openSignals(sources);
	await markNoticed(
		sources.services,
		device_id,
		open.map((s) => s.key),
		null,
	);
}

export class PushNotifier {
	private cursor: number | undefined;
	private readonly pending = new Map<string, { signal: Signal; at: number }>();
	private backoffUntil = 0;
	private backoffMs = 0;
	private lastReceipts = 0;
	private busy = false;
	private stopped = false;
	private running: Promise<void> = Promise.resolve();
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private readonly options: NotifierOptions) {}

	private get deps() {
		return this.options.sources.services;
	}

	private now(): number {
		return this.deps.clock.now().getTime();
	}

	/** Starts beating; the first beat marks where the event stream stands (no backlog). */
	start(every_ms: number): void {
		if (this.timer !== undefined) return;
		this.timer = setInterval(() => void this.beat(), every_ms);
		this.timer.unref?.();
		void this.beat();
	}

	/**
	 * No more beats; resolves once a beat under way has finished (review F-8, D-161), so the
	 * shutdown steps after it never close the database under one.
	 */
	async stop(): Promise<void> {
		this.stopped = true;
		if (this.timer !== undefined) clearInterval(this.timer);
		this.timer = undefined;
		await this.running;
	}

	/** One beat, never two at once, never after stop, never throwing. */
	beat(): Promise<TickReport | undefined> {
		if (this.busy || this.stopped) return Promise.resolve(undefined);
		this.busy = true;
		const run = this.beatOnce();
		this.running = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async beatOnce(): Promise<TickReport | undefined> {
		try {
			const report = await this.tick();
			await this.checkReceipts();
			return report;
		} catch (error) {
			this.options.logger?.warn(
				{
					event: "phone_push_beat_failed",
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"phone push beat failed",
			);
			return undefined;
		} finally {
			this.busy = false;
		}
	}

	baseline(device_id: string): Promise<void> {
		return baselineNoticed(this.options.sources, device_id);
	}

	private async newEvents(): Promise<readonly EventView[]> {
		const { surface } = this.options.sources;
		if (this.cursor === undefined) {
			this.cursor = await surface.last_event_id();
			return [];
		}
		const rows = (await surface.events(this.cursor)).slice(0, EVENTS_PER_BEAT);
		const last = rows.at(-1);
		if (last !== undefined) this.cursor = last.id;
		return rows;
	}

	/** One round: what is new for each phone, pushed within the limits. */
	async tick(): Promise<TickReport> {
		const now = this.now();
		if (now < this.backoffUntil)
			return { sent: 0, held: 0, dropped: 0, skipped: "backoff" };
		const events = await this.newEvents();
		for (const signal of await eventSignals(this.options.sources, events))
			if (!this.pending.has(signal.key))
				this.pending.set(signal.key, { signal, at: now });
		for (const [key, entry] of this.pending)
			if (now - entry.at > EVENT_KEEP_MS) this.pending.delete(key);
		const tokens = await activeTokens(this.deps);
		if (tokens.length === 0) return { sent: 0, held: 0, dropped: 0 };
		// D-182: a provider's events are applied first, so money that came in is pushed on this beat.
		await settlePaymentEvents(this.deps, this.options.logger).catch(
			() => undefined,
		);
		const open = await openSignals(this.options.sources);
		const signals = [
			...open,
			...[...this.pending.values()].map((e) => e.signal),
		];
		const badge = open.length;

		const plans: {
			token: ActiveToken;
			fresh: Signal[];
			message: PushMessage;
		}[] = [];
		let held = 0;
		for (const token of tokens) {
			const wanted = token.urgent_only
				? signals.filter((s) => s.urgent)
				: signals;
			const told = await noticedKeys(
				this.deps,
				token.device_id,
				wanted.map((s) => s.key),
			);
			const fresh = wanted.filter((s) => !told.has(s.key));
			if (fresh.length === 0) continue;
			const urgent = fresh.some((s) => s.urgent);
			if (!(await this.allowed(token.device_id, urgent, now))) {
				held += 1;
				continue;
			}
			const words = wordsFor(fresh);
			const first = fresh[0];
			plans.push({
				token,
				fresh,
				message: {
					to: token.token,
					title: words.title,
					body: words.body,
					...(fresh.length === 1 && first?.link !== undefined
						? { link: first.link }
						: {}),
					urgent,
					badge: token.urgent_only
						? open.filter((s) => s.urgent).length
						: badge,
					ttl_seconds: urgent ? TTL_URGENT_S : TTL_NORMAL_S,
					...(urgent ? {} : { collapse_id: COLLAPSE_ID }),
				},
			});
		}

		let sent = 0;
		let dropped = 0;
		for (let i = 0; i < plans.length; i += MAX_PUSH_BATCH) {
			const batch = plans.slice(i, i + MAX_PUSH_BATCH);
			let tickets: Awaited<ReturnType<PushSender["send"]>>;
			try {
				tickets = await this.options.sender.send(batch.map((p) => p.message));
			} catch (error) {
				this.failed(error, now);
				return {
					sent,
					held: held + plans.length - i,
					dropped,
					skipped: "unavailable",
				};
			}
			this.backoffMs = 0;
			for (const [n, plan] of batch.entries()) {
				const ticket = tickets[n] ?? {
					ok: false as const,
					dead: false,
					error: "bad_answer",
				};
				const message_id = await recordMessage(this.deps, {
					device_id: plan.token.device_id,
					urgent: plan.message.urgent,
					items: plan.fresh.length,
					ticket: ticket.ok
						? { ok: true, id: ticket.id }
						: { ok: false, error: ticket.error },
				});
				if (!ticket.ok && ticket.dead) {
					if (
						await dropToken(
							this.deps,
							plan.token.device_id,
							"device_not_registered",
						)
					)
						dropped += 1;
					continue;
				}
				// Told, even when the ticket was refused for another reason: never a loop of retries.
				await markNoticed(
					this.deps,
					plan.token.device_id,
					plan.fresh.map((s) => s.key),
					message_id,
				);
				if (ticket.ok) sent += 1;
			}
		}
		// An event is let go once every phone has been told about it.
		for (const [key] of this.pending) {
			let all = true;
			for (const token of tokens) {
				if (token.urgent_only) continue;
				const told = await noticedKeys(this.deps, token.device_id, [key]);
				if (!told.has(key)) all = false;
			}
			if (all) this.pending.delete(key);
		}
		await pruneNoticed(
			this.deps,
			new Date(now - NOTICED_KEEP_MS),
			open.map((s) => s.key),
		);
		return { sent, held, dropped };
	}

	private async allowed(
		device_id: string,
		urgent: boolean,
		now: number,
	): Promise<boolean> {
		const hour = await sentSince(
			this.deps,
			device_id,
			new Date(now - 3_600_000),
		);
		if (urgent)
			return (
				hour.urgent < URGENT_HOURLY_CAP &&
				(hour.last_urgent === null ||
					now - hour.last_urgent.getTime() >= URGENT_MIN_GAP_MS)
			);
		return (
			hour.all < HOURLY_CAP &&
			(hour.last === null || now - hour.last.getTime() >= MIN_GAP_MS)
		);
	}

	private failed(error: unknown, now: number): void {
		const retry = error instanceof PushUnavailable ? error.retry : true;
		this.backoffMs = retry
			? Math.min(
					BACKOFF_MOST_MS,
					this.backoffMs === 0 ? BACKOFF_FIRST_MS : this.backoffMs * 2,
				)
			: BACKOFF_MOST_MS;
		this.backoffUntil = now + this.backoffMs;
		this.options.logger?.warn(
			{
				event: "phone_push_unavailable",
				code: error instanceof PushUnavailable ? error.code : "unknown",
				retry,
			},
			"push service unavailable",
		);
	}

	/** Reads due receipts: delivered, failed, or a dead token dropped. Throttled to RECEIPT_EVERY_MS. */
	async checkReceipts(force = false): Promise<number> {
		const now = this.now();
		if (!force && now - this.lastReceipts < RECEIPT_EVERY_MS) return 0;
		if (now < this.backoffUntil) return 0;
		this.lastReceipts = now;
		const due = await receiptsDue(
			this.deps,
			new Date(now - RECEIPT_AFTER_MS),
			MAX_RECEIPT_IDS,
		);
		if (due.length === 0) return 0;
		let receipts: Awaited<ReturnType<PushSender["receipts"]>>;
		try {
			receipts = await this.options.sender.receipts(
				due.map((d) => d.ticket_id),
			);
		} catch (error) {
			this.failed(error, now);
			return 0;
		}
		let settled = 0;
		for (const message of due) {
			const receipt = receipts.get(message.ticket_id);
			if (receipt === undefined) {
				// None after a day: the push service has forgotten it.
				if (now - message.sent_at.getTime() > RECEIPT_GIVE_UP_MS) {
					await settleMessage(this.deps, message.id, {
						ok: false,
						error: "no_receipt",
					});
					settled += 1;
				}
				continue;
			}
			await settleMessage(
				this.deps,
				message.id,
				receipt.ok ? { ok: true } : { ok: false, error: receipt.error },
			);
			settled += 1;
			if (!receipt.ok && receipt.dead)
				await dropToken(this.deps, message.device_id, "device_not_registered", {
					unless_changed_since: message.sent_at,
				});
		}
		return settled;
	}

	/**
	 * A test push to one phone, for the owner to see that alerts arrive. Refused when sent less than
	 * a minute ago, or when alerts are not on for that phone.
	 */
	async test(device_id: string): Promise<
		| { ok: true }
		| {
				ok: false;
				code: "not_registered" | "too_soon" | "unavailable" | "refused";
		  }
	> {
		const tokens = await activeTokens(this.deps);
		const token = tokens.find((t) => t.device_id === device_id);
		if (token === undefined) return { ok: false, code: "not_registered" };
		const now = this.now();
		const recent = await sentSince(
			this.deps,
			device_id,
			new Date(now - TEST_GAP_MS),
		);
		if (recent.last_test !== null) return { ok: false, code: "too_soon" };
		let ticket: Awaited<ReturnType<PushSender["send"]>>[number] | undefined;
		try {
			[ticket] = await this.options.sender.send([
				{
					to: token.token,
					title: PUSH_TITLE,
					body: TEST_WORDS,
					urgent: false,
					ttl_seconds: 600,
				},
			]);
		} catch (error) {
			this.failed(error, now);
			return { ok: false, code: "unavailable" };
		}
		const t = ticket ?? {
			ok: false as const,
			dead: false,
			error: "bad_answer",
		};
		await recordMessage(this.deps, {
			device_id,
			urgent: false,
			items: 0,
			ticket: t.ok ? { ok: true, id: t.id } : { ok: false, error: t.error },
		});
		if (!t.ok && t.dead)
			await dropToken(this.deps, device_id, "device_not_registered");
		return t.ok ? { ok: true } : { ok: false, code: "refused" };
	}
}
