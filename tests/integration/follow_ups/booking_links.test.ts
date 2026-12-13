import { afterEach, describe, expect, test } from "vitest";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { runFollowUps } from "../../../src/services/follow_ups/run.js";
import { createBookingLinks } from "../../../src/services/website/booking_links.js";
import { addCall } from "./records.js";
import {
	approved,
	CONFIG,
	contactWith,
	createWorld,
	MINUTE,
	on,
	outbox,
	type World,
} from "./support.js";

const KEY = "k".repeat(32);
const SITE = { ...CONFIG, website: { address: "https://build.example" } };
const WITH_LINK =
	"{{business_name}}: sorry we missed you. Choose a time: {{booking_link}} Reply STOP to opt out.";

let w: World;
afterEach(() => w?.close());

async function missed(setting?: string, secret?: string, config = SITE) {
	w = await createWorld(
		{
			missed_call_wait_minutes: 5,
			missed_call_text_back_sending: "automatic",
			...(setting === undefined ? {} : { booking_link: setting }),
		},
		config,
	);
	const links = createBookingLinks(w.deps.config, secret);
	const deps = { ...w.deps, booking_links: links };
	await approved(w, "missed_call", WITH_LINK);
	await on(w, 26);
	const person = await contactWith(w, "transactional");
	const call = await addCall(w, {
		fromE164: person.phone,
		endReason: "caller_hangup",
	});
	w.advance(6 * MINUTE);
	const run = () => runFollowUps(deps, { now: w.now() });
	await run();
	return { call, links, run };
}

describe("the link in a follow-up", () => {
	test("26: the site's own link, for that call, once, and it opens", async () => {
		const { call, links, run } = await missed(
			"https://elsewhere.example/x",
			KEY,
		);
		await run();
		const rows = await outbox(w);
		expect(rows).toHaveLength(1);
		const token =
			/https:\/\/build\.example\/b\/(\w+) /.exec(rows[0]?.body ?? "")?.[1] ??
			"";
		expect(links?.read(token, w.now())).toEqual({
			kind: "call",
			source_id: call,
		});
		expect(rows[0]?.body).not.toContain("elsewhere");
	});
	test("26: no site: the owner's own setting; neither: nothing goes", async () => {
		await missed("https://elsewhere.example/x", undefined);
		expect((await outbox(w))[0]?.body).toContain("https://elsewhere.example/x");
		await w.close();
		await missed(undefined, undefined);
		expect(await outbox(w)).toEqual([]);
	});
	test("16: the first written reply may carry it too", async () => {
		w = await createWorld({ first_reply_window_minutes: 30 }, SITE);
		const links = createBookingLinks(w.deps.config, KEY);
		const deps = { ...w.deps, booking_links: links };
		await approved(
			w,
			"first_reply_written",
			"{{business_name}}: thank you. Choose a time: {{booking_link}} Reply STOP to opt out.",
		);
		await on(w, 16);
		const person = await contactWith(w, "transactional");
		await recordInboundMessage(deps, {
			channel: "sms",
			provider_message_id: "m-1",
			provider: "simulated",
			from: person.phone,
			body: "Do you build decks?",
		});
		w.advance(MINUTE);
		await runFollowUps(deps, { now: w.now() });
		expect((await outbox(w))[0]?.body).toContain("https://build.example/b/i1");
	});
});
