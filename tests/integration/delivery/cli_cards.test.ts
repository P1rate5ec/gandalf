import { afterEach, expect, test } from "vitest";
import { deliverySender } from "../../../src/cli/carrier_settings.js";
import { type DeliverContext, runDeliver } from "../../../src/cli/deliver.js";
import { loadEnv } from "../../../src/config/env.js";
import { NOT_SHOWN } from "../../../src/domain/delivery/card_address.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { contactWith, createDelivery, queued } from "./support.js";

/*
 * m-1 at the command line (ported from lane/k1-int): `pnpm deliver --waiting` lists what waits for
 * the owner's yes without a card number, and `--approve` takes no yes for one that may hold one.
 * The card is the networks' published test number; the rest is made up.
 */

const CARD = "4111111111111111";
let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});

async function cli(argv: string[]) {
	const loaded = loadEnv({});
	let out = "";
	const ctx: DeliverContext = {
		deps: d.deps,
		env: loaded,
		sender: deliverySender(loaded, { twilio: "http://127.0.0.1:1" }),
		stdout: (text) => {
			out += text;
		},
		stderr: (text) => {
			out += text;
		},
		wait: async () => false,
	};
	return { code: await runDeliver(argv, ctx), out };
}

test("--waiting shows no card number, and --approve refuses a message that may hold one", async () => {
	d = await createDelivery();
	const contact = await contactWith(d.w, null);
	const address = await queued(d.w, contact, { toAddress: `+1${CARD}` });
	const words = await queued(d.w, contact, {
		body: `Pay with ${CARD.replace(/(\d{4})(?=\d)/g, "$1 ")} please.`,
	});
	const listed = await cli(["--waiting"]);
	expect(listed.code).toBe(0);
	expect(listed.out).toContain(address);
	expect(listed.out).toContain(words);
	expect(listed.out.replace(/\D/g, " ")).not.toMatch(
		/4111\s?1111\s?1111\s?1111/,
	);
	expect(listed.out).toContain(NOT_SHOWN);
	expect(listed.out).toContain(CARD_REDACTION_MARK);
	for (const id of [address, words]) {
		const refused = await cli(["--approve", id, "--by", "the owner"]);
		expect(refused).toEqual({
			code: 1,
			out: "deliver: not approved (holds_card)\n",
		});
	}
});
