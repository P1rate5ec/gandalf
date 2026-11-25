// M9 (review of 2026-11-24): chats on the website and withheld callers each have their own cap.
import { afterEach, beforeEach, expect, test } from "vitest";
import { calls } from "../../../src/db/schema.js";
import { WEB_CHAT_PROVIDER } from "../../../src/domain/shared/web_forms.js";
import { checkSpendCaps } from "../../../src/services/spend_caps.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({
		limits: { max_withheld_calls_per_day: 2, max_web_chats_per_day: 3 },
	});
});
afterEach(() => deps.close());

async function add(n: number, provider: string, from: string | null = null) {
	await deps.db.insert(calls).values(
		Array.from({ length: n }, (_, i) => ({
			direction: "inbound" as const,
			provider,
			providerCallId: `${provider}-${from}-${i}`,
			fromE164: from,
			startedAt: START,
		})),
	);
}
const verdict = (provider: string, from: string | null = null) =>
	checkSpendCaps(deps, {
		call_id: deps.ids.uuid(),
		from_e164: from,
		started_at: START,
		provider,
	});

test("chats use up none of the calls a withheld caller has left", async () => {
	await add(10, WEB_CHAT_PROVIDER);
	expect(await verdict("twilio")).toMatchObject({ over: null, calls_total: 0 });
	expect(await verdict(WEB_CHAT_PROVIDER)).toMatchObject({
		over: "web_chat",
		caps_over: ["web_chat"],
		calls_total: 10,
	});
});
test("withheld callers use up none of the chats, and have their own cap", async () => {
	await add(2, "twilio");
	expect(await verdict("twilio")).toMatchObject({ over: "withheld" });
	expect(await verdict(WEB_CHAT_PROVIDER)).toMatchObject({ over: null });
});
test("a chat never counts with the calls of a number", async () => {
	await add(3, WEB_CHAT_PROVIDER);
	expect(await verdict("twilio", "+14165550123")).toMatchObject({
		over: null,
		calls_total: 0,
	});
});
