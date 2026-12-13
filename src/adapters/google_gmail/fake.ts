import type { ApiFailure, ApiResult } from "../oauth/port.js";
import type { GmailDraftInput, GmailMessage, GmailPort } from "./port.js";

/** An in-memory Gmail for tests and the practice drive: labels, messages, drafts; nothing is sent. */
export class FakeGmail implements GmailPort {
	email = "owner@example.test";
	labelList: { id: string; name: string }[] = [
		{ id: "INBOX", name: "INBOX" },
		{ id: "Label_1", name: "Gandalf" },
	];
	/** Messages by label id. */
	readonly messages = new Map<string, GmailMessage[]>();
	readonly drafts: (GmailDraftInput & { draft_id: string })[] = [];
	/** Every call, by name, so a test can say what was (never) called. */
	readonly calls: string[] = [];
	/** The next calls fail with this, once each. */
	failNext: ApiFailure[] = [];

	private fail<T>(name: string): ApiResult<T> | undefined {
		this.calls.push(name);
		const code = this.failNext.shift();
		return code === undefined ? undefined : { ok: false, code };
	}

	add(label_id: string, message: GmailMessage): void {
		this.messages.set(label_id, [
			...(this.messages.get(label_id) ?? []),
			message,
		]);
	}

	async profile() {
		return (
			this.fail<{ email: string }>("profile") ?? {
				ok: true as const,
				value: { email: this.email },
			}
		);
	}
	async labels() {
		return (
			this.fail<{ id: string; name: string }[]>("labels") ?? {
				ok: true as const,
				value: [...this.labelList],
			}
		);
	}
	async messageIds(input: {
		label_id: string;
		newer_than_days: number;
		max: number;
	}) {
		return (
			this.fail<string[]>("messageIds") ?? {
				ok: true as const,
				value: [...(this.messages.get(input.label_id) ?? [])]
					.sort((a, b) => b.received_at.getTime() - a.received_at.getTime())
					.slice(0, input.max)
					.map((m) => m.id),
			}
		);
	}
	async message(id: string) {
		const failed = this.fail<GmailMessage>("message");
		if (failed !== undefined) return failed;
		for (const list of this.messages.values()) {
			const found = list.find((m) => m.id === id);
			if (found !== undefined) return { ok: true as const, value: found };
		}
		return { ok: false as const, code: "not_found" as const };
	}
	async createDraft(input: GmailDraftInput) {
		const failed = this.fail<{ draft_id: string }>("createDraft");
		if (failed !== undefined) return failed;
		const draft_id = `r-${this.drafts.length + 1}`;
		this.drafts.push({ ...input, draft_id });
		return { ok: true as const, value: { draft_id } };
	}
}
