import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import {
	databasePorts,
	lazyDatabase,
} from "../../../src/cli/carrier_server.js";
import { deliverySender } from "../../../src/cli/carrier_settings.js";
import { type DeliverContext, runDeliver } from "../../../src/cli/deliver.js";
import { loadEnv } from "../../../src/config/env.js";
import { LINE, startCarrier } from "../http/carrier/fake_carrier.js";
import { contactWith, createDelivery, queued, rows } from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
const servers: Server[] = [];
afterEach(async () => {
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise((done) => s.close(done));
	}
	await d?.close();
});
const FULL = {
	BRAIN_API_TOKEN: "b".repeat(20),
	TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`,
	TWILIO_AUTH_TOKEN: "t".repeat(32),
	TWILIO_PHONE_NUMBER: LINE,
	CARRIER_PUBLIC_URL: "https://phone.example.test",
	DELIVERY_SINCE: "2030-01-01T00:00:00Z",
};
/** The provider's API on this machine. */
async function provider() {
	const seen: URLSearchParams[] = [];
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			seen.push(new URLSearchParams(body));
			res.writeHead(201, { "content-type": "application/json" });
			res.end(JSON.stringify({ sid: `SM${seen.length}`, status: "queued" }));
		});
	});
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, seen };
}
async function cli(
	env: Record<string, string>,
	argv: string[],
	twilio = "http://127.0.0.1:1",
) {
	const loaded = loadEnv(env);
	let out = "";
	const ctx: DeliverContext = {
		deps: d.deps,
		env: loaded,
		sender: deliverySender(loaded, { twilio }),
		stdout: (text) => {
			out += text;
		},
		stderr: (text) => {
			out += text;
		},
		wait: async () => false,
	};
	const code = await runDeliver(argv, ctx);
	return { code, out };
}

test("by default `pnpm deliver` sends nothing; half configured it refuses by name", async () => {
	d = await createDelivery();
	expect(await cli({}, [])).toMatchObject({ code: 0 });
	const refused = await cli({ DELIVERY_OUTBOUND_MESSAGES: "on" }, []);
	expect(refused.code).toBe(1);
	expect(refused.out).toContain("DELIVERY_SINCE");
	for (const argv of [["--loop", "--dry-run"], ["--approve", "x"], ["--bad"]])
		expect((await cli({}, argv)).code).toBe(2);
});
test("the way to the first message: waiting, approved, dry run, sent to the one number on the list, reported", async () => {
	d = await createDelivery();
	const p = await provider();
	const contact = await contactWith(d.w, null);
	const other = await contactWith(d.w, null);
	const id = await queued(d.w, contact);
	const second = await queued(d.w, other);
	const env = {
		...FULL,
		DELIVERY_OUTBOUND_MESSAGES: "on",
		DELIVERY_ALLOW_LIST: contact.phone,
	};
	expect((await cli(env, ["--waiting"])).out).toContain(id);
	for (const one of [id, second])
		expect((await cli(env, ["--approve", one, "--by", "the owner"])).code).toBe(
			0,
		);
	const dry = await cli(env, ["--dry-run"]);
	expect(dry.out).toContain(`would send  outbound_message  ${id}`);
	expect(dry.out).toContain(
		`would hold  outbound_message  ${second}  not_allowed`,
	);
	expect(dry.out).not.toContain(contact.phone);
	expect(p.seen).toEqual([]);
	const went = await cli(env, ["--loop"], p.url);
	expect(went.out).toContain("sent 1");
	expect(p.seen.map((f) => f.get("To"))).toEqual([contact.phone]);
	const [row] = await rows(d.w);
	expect(p.seen[0]?.get("StatusCallback")).toBe(
		`https://phone.example.test/twilio/message-status?d=${row?.id}`,
	);
	const c = await startCarrier({
		deps: databasePorts(
			loadEnv(env, { required: ["BRAIN_API_TOKEN"] }),
			async () => d.deps,
		),
	});
	try {
		await c.post(`/twilio/message-status?d=${row?.id}`, {
			MessageSid: "SM1",
			MessageStatus: "delivered",
		});
	} finally {
		await c.close();
	}
	expect(await rows(d.w)).toMatchObject([{ state: "delivered" }]);
	expect((await cli(env, ["--list"])).out).toContain("delivered");
});
test("a text comes in, is kept, and its reply really goes only when replies are on and the writer is listed", async () => {
	d = await createDelivery();
	const p = await provider();
	const writer = "+14165550147";
	for (const [env, sent] of [
		[{ CARRIER_TEXT_REPLIES: "off", DELIVERY_ALLOW_LIST: writer }, 0],
		[{ CARRIER_TEXT_REPLIES: "on" }, 0],
		[{ CARRIER_TEXT_REPLIES: "on", DELIVERY_ALLOW_LIST: writer }, 1],
	] as const) {
		const loaded = loadEnv(
			{ ...FULL, ...env },
			{ required: ["BRAIN_API_TOKEN"] },
		);
		const c = await startCarrier({
			deps: databasePorts(
				loaded,
				async () => d.deps,
				deliverySender(loaded, { twilio: p.url }),
			),
		});
		try {
			await c.post("/twilio/sms", {
				MessageSid: `SM${sent}${Object.keys(env).length}`,
				From: writer,
				To: LINE,
				Body: "hi",
			});
			await c.app.carrier.texts.idle();
		} finally {
			await c.close();
		}
		expect(p.seen.length).toBe(sent);
	}
	expect(p.seen[0]?.get("Body")).toBe("Hello.");
});
test("a database that is away is tried again when it is next needed", async () => {
	d = await createDelivery();
	let up = false;
	let opened = 0;
	const lazy = lazyDatabase(async () => {
		opened++;
		if (!up) throw new Error("away");
		return { db: d.deps.db, close: async () => undefined } as never;
	});
	await expect(lazy.get()).rejects.toThrow();
	up = true;
	await lazy.get();
	await lazy.get();
	expect(opened).toBe(2);
	await lazy.close();
});
