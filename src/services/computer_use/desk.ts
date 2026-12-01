import { randomBytes } from "node:crypto";
import {
	actionKey,
	type ComputerAction,
	type ComputerActionName,
	DEFAULT_ACTIONS_PER_MINUTE,
	DEFAULT_ACTIONS_PER_SESSION,
	DEFAULT_SESSION_MS,
	type DenyReason,
	decide,
	type PolicyDecision,
} from "../../domain/computer_use/policy.js";

/**
 * Live computer-use sessions for one process. Short-lived tokens, an allow-list
 * per task, a kill switch, and one-time approvals for tier 2. Restarting the
 * process drops every session (fail closed). This object does not write to the
 * database and does not hold card numbers, secrets, or a database handle.
 */

export interface DeskSessionView {
	readonly id: string;
	readonly label: string;
	readonly allow: readonly ComputerActionName[];
	readonly expires_at_ms: number;
	readonly actions: number;
	readonly pending: readonly {
		id: string;
		action_key: string;
		summary: string;
	}[];
}

export interface DeskActionResult {
	readonly effect: PolicyDecision["effect"] | "executed";
	readonly reason?: DenyReason;
	readonly approval_id?: string;
	readonly summary: string;
}

interface Pending {
	id: string;
	session_id: string;
	action: ComputerAction;
	action_key: string;
}

interface LiveSession {
	id: string;
	token: string;
	label: string;
	allow: ComputerActionName[];
	expiresAtMs: number;
	windowStart: number;
	windowCount: number;
	total: number;
	approved: Set<string>;
	used: Set<string>;
}

const MAX_SESSIONS = 20;
const MAX_PENDING = 50;

function summaryOf(action: ComputerAction): string {
	if (action.name === "type") return "type text";
	if (action.name === "key") return `key ${action.key ?? ""}`.slice(0, 40);
	if (action.name === "open_app")
		return `open app ${action.app ?? ""}`.slice(0, 80);
	if (action.name === "open_file") return "open a file";
	if (action.name === "click")
		return `click ${action.x ?? "?"},${action.y ?? "?"}`;
	return action.name;
}

export class ComputerDesk {
	private killed = false;
	private readonly sessions = new Map<string, LiveSession>();
	private readonly pending = new Map<string, Pending>();

	constructor(private readonly now: () => number) {}

	kill(): void {
		this.killed = true;
		this.sessions.clear();
		this.pending.clear();
	}

	isKilled(): boolean {
		return this.killed;
	}

	start(input: {
		label: string;
		allow: readonly ComputerActionName[];
		ttlMs?: number;
	}):
		| { id: string; token: string; expires_at_ms: number }
		| { error: "killed" | "full" } {
		if (this.killed) return { error: "killed" };
		if (this.sessions.size >= MAX_SESSIONS) return { error: "full" };
		const now = this.now();
		const id = randomBytes(16).toString("hex");
		const token = randomBytes(32).toString("hex");
		const expiresAtMs = now + (input.ttlMs ?? DEFAULT_SESSION_MS);
		this.sessions.set(id, {
			id,
			token,
			label: input.label.slice(0, 80),
			allow: [...input.allow],
			expiresAtMs,
			windowStart: now,
			windowCount: 0,
			total: 0,
			approved: new Set(),
			used: new Set(),
		});
		return { id, token, expires_at_ms: expiresAtMs };
	}

	sessionForToken(token: string): string | undefined {
		for (const session of this.sessions.values()) {
			if (session.token === token) return session.id;
		}
		return undefined;
	}

	request(sessionId: string, action: ComputerAction): DeskActionResult {
		const session = this.sessions.get(sessionId);
		if (session === undefined)
			return { effect: "deny", reason: "expired", summary: "no session" };
		const now = this.now();
		if (now - session.windowStart >= 60_000) {
			session.windowStart = now;
			session.windowCount = 0;
		}
		const decision = decide({
			nowMs: now,
			killed: this.killed,
			expiresAtMs: session.expiresAtMs,
			allow: session.allow,
			actionsThisMinute: session.windowCount,
			actionsThisSession: session.total,
			perMinute: DEFAULT_ACTIONS_PER_MINUTE,
			perSession: DEFAULT_ACTIONS_PER_SESSION,
			approvedKeys: [...session.approved],
			usedKeys: [...session.used],
			action,
		});
		if (decision.effect === "deny")
			return {
				effect: "deny",
				reason: decision.reason,
				summary: summaryOf(action),
			};
		if (decision.effect === "needs_approval") {
			if (this.pending.size >= MAX_PENDING)
				return {
					effect: "deny",
					reason: "rate_limited",
					summary: summaryOf(action),
				};
			const id = randomBytes(16).toString("hex");
			this.pending.set(id, {
				id,
				session_id: sessionId,
				action,
				action_key: decision.action_key,
			});
			return {
				effect: "needs_approval",
				approval_id: id,
				summary: summaryOf(action),
			};
		}
		session.windowCount += 1;
		session.total += 1;
		if (decision.effect === "allow" && tierNeedsUse(action))
			session.used.add(actionKey(action));
		return { effect: "executed", summary: summaryOf(action) };
	}

	approve(approvalId: string): DeskActionResult {
		const item = this.pending.get(approvalId);
		if (item === undefined)
			return { effect: "deny", reason: "approval_missing", summary: "missing" };
		const session = this.sessions.get(item.session_id);
		if (session === undefined || this.killed)
			return { effect: "deny", reason: "killed", summary: item.action.name };
		session.approved.add(item.action_key);
		this.pending.delete(approvalId);
		return this.request(item.session_id, item.action);
	}

	deny(approvalId: string): void {
		this.pending.delete(approvalId);
	}

	view(): {
		killed: boolean;
		sessions: DeskSessionView[];
	} {
		const now = this.now();
		const sessions: DeskSessionView[] = [];
		for (const session of this.sessions.values()) {
			if (session.expiresAtMs <= now) continue;
			const pending = [...this.pending.values()]
				.filter((item) => item.session_id === session.id)
				.map((item) => ({
					id: item.id,
					action_key: item.action_key,
					summary: summaryOf(item.action),
				}));
			sessions.push({
				id: session.id,
				label: session.label,
				allow: session.allow,
				expires_at_ms: session.expiresAtMs,
				actions: session.total,
				pending,
			});
		}
		return { killed: this.killed, sessions };
	}
}

function tierNeedsUse(action: ComputerAction): boolean {
	return (
		action.name === "click" ||
		action.name === "double_click" ||
		action.name === "type" ||
		action.name === "key" ||
		action.name === "open_app" ||
		action.name === "open_file"
	);
}
