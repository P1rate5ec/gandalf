import { createHash } from "node:crypto";
import { ApiError } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { Approval, GandalfApi } from "../api/types";
import { approvalKindLabel, decide, messageIdOf, shownDigest } from "../lib/approve";
import { REFUSAL_WORDS, refusalWords } from "../lib/refusals";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const ok = async () => ({ ok: true as const });

function approval(payload: string, extra: Partial<Approval> = {}): Approval {
	return {
		id: "message:7c0f2a1e-5b3d-4e6f-8a9b-000000000001",
		kind: "message",
		title: "Send this message?",
		summary: "sms to Ada",
		payload,
		payload_sha256: sha(payload),
		expires_at: null,
		needs_face_id: true,
		...extra,
	};
}

function apiAnswering(answer: GandalfApi["answerApproval"]): GandalfApi {
	return Object.assign(new MockGandalf({ delayMs: 0 }), { answerApproval: answer });
}

describe("approving only what was shown", () => {
	it("sends the digest of the UTF-8 bytes shown, which is what the computer hashes", async () => {
		const a = approval("Send by sms to Ada Okafor (+14165550164)\nTemplate: owner_reply\n\nSee you at 9 — café ☕");
		const spy = jest.fn(async () => ({ outcome: "approved" as const }));
		const r = await decide(apiAnswering(spy), a, "approve", ok);
		expect(r).toEqual({ done: true, outcome: "approved" });
		expect(spy).toHaveBeenCalledWith(a.id, "approve", sha(a.payload));
	});

	it("refuses when the computer's hash is not of the shown bytes (as built for an assistant payload with escaped characters)", async () => {
		// The computer shows `\\u{200b}` for an invisible character but hashes the raw text.
		const raw = '{"note":"hi​there"}';
		const shown = '{"note":"hi\\u{200b}there"}';
		const a = approval(shown, { id: "assistant:x", kind: "assistant", payload_sha256: sha(raw) });
		expect(await shownDigest(a)).toBeNull();
		const spy = jest.fn();
		const confirm = jest.fn(ok);
		const r = await decide(apiAnswering(spy), a, "approve", confirm);
		expect(r).toMatchObject({ done: false, why: "not_what_was_shown" });
		expect(spy).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();
	});

	it("never approves a payload holding a card number", async () => {
		const spy = jest.fn();
		const r = await decide(apiAnswering(spy), approval("Card 4242 4242 4242 4242"), "approve", ok);
		expect(r).toMatchObject({ done: false, why: "card_number" });
		expect(spy).not.toHaveBeenCalled();
	});

	it.each([
		["not_found", 404],
		["already_answered", 409],
		["holds_card", 409],
		["unavailable", 503],
	] as const)("turns the refusal %s into plain words", async (code, status) => {
		const api = apiAnswering(async () => {
			throw new ApiError("server", code, "server words", status);
		});
		const r = await decide(api, approval("Hello"), "decline", ok);
		expect(r).toEqual({ done: false, why: "refused", refusal: code, message: REFUSAL_WORDS[code] });
	});

	it("labels the as-built kinds and splits message ids", () => {
		expect(approvalKindLabel("follow_up")).toBe("Automatic message");
		expect(approvalKindLabel("assistant")).toBe("Your assistant");
		expect(approvalKindLabel("purchase_request")).toBe("Purchase request");
		expect(messageIdOf("message:abc")).toBe("abc");
		expect(messageIdOf("assistant:abc")).toBeNull();
	});
});

describe("refusal words", () => {
	it("uses the office's own sentence for a step that isn't allowed", () => {
		expect(refusalWords(new ApiError("server", "invalid_transition", "A request that is approved cannot be rejected.", 409))).toBe(
			"A request that is approved cannot be rejected. Nothing was done.",
		);
		expect(refusalWords(new ApiError("server", "changed", "x", 409))).toBe(REFUSAL_WORDS.changed);
		expect(refusalWords(new ApiError("offline", "offline", "x", null))).toBe(REFUSAL_WORDS.offline);
	});
});
