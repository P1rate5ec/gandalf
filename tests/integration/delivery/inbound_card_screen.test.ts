import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { inboundMessages } from "../../../src/db/schema.js";
import { classifyInbound } from "../../../src/domain/automations/engine/stops.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/redact_card_numbers.js";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { createWorld, type World } from "../follow_ups/support.js";

/* FL-98: a card number sent by text or WhatsApp is never kept in the stored body. */

let w: World | undefined;
afterEach(async () => {
	await w?.close();
	w = undefined;
});

const FROM = "+14165550147";
/* WhatsApp arrives on the "sms" channel with its own provider name (src/cli/carrier_server.ts). */
const send = (
	body: string,
	id: string,
	provider: "twilio" | "twilio_whatsapp" = "twilio",
) =>
	recordInboundMessage(must(w).deps, {
		channel: "sms",
		provider,
		provider_message_id: id,
		from: FROM,
		body,
	});
const must = <T>(v: T | undefined): T => {
	if (v === undefined) throw new Error("no world");
	return v;
};
const stored = async (message_id: string) => {
	const [row] = await must(w)
		.deps.db.select({ body: inboundMessages.body })
		.from(inboundMessages)
		.where(eq(inboundMessages.id, message_id));
	return row?.body;
};

test.each([
	["twilio", "spaced", "my card is 4111 1111 1111 1111 thanks"],
	["twilio_whatsapp", "bare", "pay with 4111111111111111"],
	["twilio", "dashed", "4111-1111-1111-1111 exp 09/29"],
] as const)(
	"%s, %s: the card number is not stored",
	async (provider, _kind, body) => {
		w = await createWorld();
		const recorded = await send(body, `SM-${_kind}`, provider);
		const kept = await stored(recorded.message_id);
		expect(kept).toBeDefined();
		expect(kept).toContain(CARD_REDACTION_MARK);
		expect(kept?.replace(/\D/g, "")).not.toContain("4111111111111111");
	},
);

test("a labelled security code beside the card number is removed too", async () => {
	w = await createWorld();
	const recorded = await send(
		"card 4111 1111 1111 1111, security code 123",
		"SM-cvv",
	);
	const kept = (await stored(recorded.message_id)) ?? "";
	expect(kept).not.toMatch(/\b123\b/);
});

test("a body with no card number is stored exactly as it came", async () => {
	w = await createWorld();
	const body = "Can you come Tuesday? Call me at 416-555-0147, ref #20231";
	const recorded = await send(body, "SM-plain");
	expect(await stored(recorded.message_id)).toBe(body);
});

test("a card number that straddles the length bound is still removed", async () => {
	w = await createWorld();
	const body = `${"a ".repeat(1995)}4111 1111 1111 1111`;
	const recorded = await send(body, "SM-long");
	const kept = (await stored(recorded.message_id)) ?? "";
	expect(kept.replace(/\D/g, "")).not.toContain("41111111");
});

test("an opt-out is read from the text as sent, not from the screened copy", async () => {
	w = await createWorld();
	const body = "STOP 4111 1111 1111 1111";
	const recorded = await send(body, "SM-stop");
	expect(recorded.classification).toBe(classifyInbound(body));
	expect(recorded.classification).not.toBe("other");
	expect(await stored(recorded.message_id)).toContain(CARD_REDACTION_MARK);
});
