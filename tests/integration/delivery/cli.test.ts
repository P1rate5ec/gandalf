import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	databasePorts,
	lazyDatabase,
} from "../../../src/cli/carrier_server.js";
import { deliverySender } from "../../../src/cli/carrier_settings.js";
import { type DeliverContext, runDeliver } from "../../../src/cli/deliver.js";
import { loadEnv } from "../../../src/config/env.js";
import { sendingOf } from "../../../src/domain/heartbeat/words.js";
import { readBeats, recordWorker } from "../../../src/services/heartbeats.js";
import { LINE, startCarrier } from "../http/carrier/fake_carrier.js";
import {
	approve,
	call,
	contactWith,
	createDelivery,
	FakeSender,
	OWNER,
	queued,
	rows,
	START,
} from "./support.js";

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
	over: Partial<DeliverContext> = {},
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
		...over,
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

// F-02, Task 4: what the worker says of itself is what "Test mode: nothing is sent" rests on.
describe("the delivery worker's state word", () => {
	const worker = async () => (await readBeats(d.deps)).worker;
	const rename = (from: string, to: string) =>
		d.deps.db.execute(sql.raw(`alter table ${from} rename to ${to}`));
	/** One approved message to one allow-listed person, and the settings that would send it. */
	async function oneToSend() {
		const contact = await contactWith(d.w, null);
		await approve(d.w, await queued(d.w, contact));
		return {
			...FULL,
			DELIVERY_OUTBOUND_MESSAGES: "on",
			DELIVERY_ALLOW_LIST: contact.phone,
		};
	}

	// Catches: a heartbeat from a command that only looks, from the owner's release (the office
	// role), or from a worker that refuses (which would say "off", or "on", of a worker that is not).
	test("the worker records off when every switch is off, and nothing when it only looks or refuses", async () => {
		d = await createDelivery();
		const contact = await contactWith(d.w, null);
		const id = await queued(d.w, contact);
		for (const argv of [
			["--dry-run"],
			["--list"],
			["--waiting"],
			["--approve", id, "--by", "the owner"],
			["--bad"],
		])
			await cli({}, argv);
		expect(await worker()).toBeNull();
		for (const argv of [[], ["--loop"]])
			expect((await cli({ DELIVERY_OUTBOUND_MESSAGES: "on" }, argv)).code).toBe(
				1,
			);
		expect(await worker()).toBeNull();
		expect((await cli({}, [])).code).toBe(0);
		expect(await worker()).toMatchObject({
			state: "off",
			last_ok_at: d.deps.clock.now(),
			last_error_kind: null,
		});
	});

	// A refusing worker beside a sending one: it says nothing about the other.
	test("a worker that refuses leaves what another recorded", async () => {
		d = await createDelivery();
		await recordWorker(d.deps, "on", { ok: true });
		const before = await worker();
		d.deps.clock.advance(3_600_000);
		await cli({ DELIVERY_OUTBOUND_MESSAGES: "on" }, ["--loop"]);
		expect(await worker()).toEqual(before);
	});

	// Catches: one of the five switches forgotten (C3 counts text replies, which `pnpm carrier` sends).
	test.each([
		["DELIVERY_OUTBOUND_MESSAGES", {}],
		["DELIVERY_FOLLOW_UPS", {}],
		["DELIVERY_OWNER_ALERTS", { OWNER_ALERT_TO: OWNER }],
		["DELIVERY_CALL_NOTES", { OWNER_ALERT_TO: OWNER }],
		["CARRIER_TEXT_REPLIES", {}],
	])("with %s on it records on", async (name, more) => {
		d = await createDelivery();
		const env = { ...FULL, ...more, [name]: "on" };
		expect((await cli(env, ["--loop"], (await provider()).url)).code).toBe(0);
		expect(await worker()).toMatchObject({ state: "on", last_ok_at: START });
	});

	// F-01. Catches: the fifth switch left out of `stateOf`, so that the owner is texted while every
	// page says "Test mode: nothing is sent"; the word written after the first note went.
	test.each([[[]], [["--loop"]]])(
		"with only call notes on it has recorded on before a note goes (%j)",
		async (argv) => {
			d = await createDelivery();
			await recordWorker(d.deps, "off");
			expect((await readBeats(d.deps)).worker?.state).toBe("off");
			const now = d.deps.clock.now().getTime();
			await call(d.w, {
				startedAt: new Date(now - 5 * 60_000),
				endedAt: new Date(now - 61_000),
				endReason: "caller_hangup",
			});
			const sender = new FakeSender();
			const during: unknown[] = [];
			sender.before = async () => {
				const beats = await readBeats(d.deps);
				during.push([
					beats.worker?.state,
					sendingOf(beats.worker, d.deps.clock.now()),
				]);
			};
			const env = {
				...FULL,
				DELIVERY_SINCE: new Date(now - 3_600_000).toISOString(),
				DELIVERY_CALL_NOTES: "on",
				OWNER_ALERT_TO: OWNER,
				DELIVERY_ALLOW_LIST: OWNER,
			};
			expect((await cli(env, argv, undefined, { sender })).code).toBe(0);
			expect(sender.sent).toMatchObject([{ channel: "sms", to: OWNER }]);
			expect(during).toEqual([["on", "on"]]);
		},
	);

	// Catches: the word written after the pass, so that the first message goes out while the page
	// says "Test mode: nothing is sent".
	test.each([[[]], [["--loop"]]])(
		"it has recorded on before it sends anything (%j)",
		async (argv) => {
			d = await createDelivery();
			const env = await oneToSend();
			await recordWorker(d.deps, "off");
			const sender = new FakeSender();
			const during: unknown[] = [];
			sender.before = async () => {
				during.push(await worker());
			};
			expect((await cli(env, argv, undefined, { sender })).code).toBe(0);
			expect(sender.sent).toHaveLength(1);
			expect(during).toMatchObject([{ state: "on", last_ok_at: null }]);
			expect(await worker()).toMatchObject({
				state: "on",
				last_ok_at: d.deps.clock.now(),
			});
		},
	);

	// Review Focus 5. Catches: a worker that sends although nobody can be told.
	test.each([[[]], [["--loop"]]])(
		"a worker that cannot record itself sends nothing (%j)",
		async (argv) => {
			d = await createDelivery();
			const p = await provider();
			const env = await oneToSend();
			await rename("process_heartbeats", "gone");
			const refused = await cli(env, argv, p.url);
			expect(refused.code).toBe(1);
			expect(refused.out).toContain(
				"deliver: refusing to send. Its state cannot be recorded; run pnpm db:migrate and pnpm db:grant-runtime as the owner role",
			);
			expect(refused.out).not.toMatch(/sent \d|process_heartbeats|insert/i);
			expect(p.seen).toEqual([]);
			expect(await rows(d.w)).toEqual([]);
		},
	);

	// Review Focus 5, the other half. Catches: an emergency text held back by a page's row.
	test("once running, a heartbeat that fails holds nothing back", async () => {
		d = await createDelivery();
		const p = await provider();
		const env = await oneToSend();
		let waits = 0;
		const ran = await cli(
			{ ...env, DELIVERY_OUTBOUND_MESSAGES: "on" },
			["--loop"],
			p.url,
			{
				wait: async () => {
					waits++;
					if (waits === 1) {
						await rename("process_heartbeats", "gone");
						const other = await queued(d.w, {
							id: (await contactRow()).id,
							phone: String(env.DELIVERY_ALLOW_LIST),
						});
						await approve(d.w, other);
						return true;
					}
					return false;
				},
			},
		);
		expect(ran.code).toBe(0);
		expect(p.seen).toHaveLength(2);
		expect(ran.out.match(/^deliver: heartbeat_failed$/gm)).toHaveLength(1);
		expect(ran.out).not.toMatch(/process_heartbeats|relation/);
	});
	const contactRow = async () => {
		const [row] = (
			await d.deps.db.execute(sql`select id from contacts limit 1`)
		).rows;
		return { id: String(row?.id) };
	};

	test("a refused key and a failed pass are its error kinds; the state stays on", async () => {
		d = await createDelivery();
		const env = await oneToSend();
		const sender = new FakeSender();
		sender.answers.push("not_configured");
		await cli(env, ["--loop"], undefined, { sender });
		expect(await worker()).toMatchObject({
			state: "on",
			last_ok_at: null,
			last_error_kind: "provider_refused",
		});
		await rename("carrier_deliveries", "gone");
		const failed = await cli(env, ["--loop"], undefined, { sender });
		expect(failed.out).toContain("deliver: pass_failed");
		expect(await worker()).toMatchObject({
			state: "on",
			last_ok_at: null,
			last_error_kind: "database",
		});
		await rename("gone", "carrier_deliveries");
	});

	const nextMessage = async (env: Record<string, string>) =>
		approve(
			d.w,
			await queued(d.w, {
				id: (await contactRow()).id,
				phone: String(env.DELIVERY_ALLOW_LIST),
			}),
		);
	const saysNow = async () => sendingOf(await worker(), d.deps.clock.now());

	// Fix round 1, F1, scenario A: the computer sleeps for more than ten minutes and the off loop
	// wakes first; the sender's next pass sends before it records. Catches: any age at which "off"
	// goes over "on", and a sender believed stopped because it was asleep.
	test("both asleep for eleven minutes, the off worker wakes first: nothing is sent under test mode", async () => {
		d = await createDelivery();
		const env = await oneToSend();
		const sender = new FakeSender();
		const during: string[] = [];
		sender.before = async () => {
			during.push(await saysNow());
		};
		let waits = 0;
		const ran = await cli(env, ["--loop"], undefined, {
			sender,
			wait: async () => {
				if (++waits > 1) return false;
				d.deps.clock.advance(600_001);
				expect((await cli({}, ["--loop"])).code).toBe(0);
				await nextMessage(env);
				return true;
			},
		});
		expect(ran.code).toBe(0);
		expect(sender.sent).toHaveLength(2);
		expect(during).toEqual(["on", "not_known"]);
		expect(await saysNow()).toBe("on");
	});

	// F1, scenario B: the sender's own heartbeats fail (its grant, the table) and it goes on, as it
	// must. Catches: "off" over an "on" that only looks old; nothing would ever correct it.
	test("a sender whose heartbeats fail is never called off, then or an hour later", async () => {
		d = await createDelivery();
		const env = await oneToSend();
		const sender = new FakeSender();
		const during: string[] = [];
		sender.before = async () => {
			during.push(await saysNow());
		};
		let waits = 0;
		const ran = await cli(env, ["--loop"], undefined, {
			sender,
			wait: async () => {
				if (++waits > 1) return false;
				// Only the sending worker's word fails; the off worker's would be written.
				await d.deps.db.execute(
					sql`create function no_on() returns trigger language plpgsql as 'begin if new.state = ''on'' then raise exception ''no''; end if; return new; end'`,
				);
				await d.deps.db.execute(
					sql`create trigger no_on before insert or update on process_heartbeats for each row execute function no_on()`,
				);
				d.deps.clock.advance(600_001);
				expect((await cli({}, [])).code).toBe(0);
				await nextMessage(env);
				return true;
			},
		});
		expect(ran.code).toBe(0);
		expect(ran.out).toContain("deliver: heartbeat_failed");
		expect(sender.sent).toHaveLength(2);
		expect(during).toEqual(["on", "not_known"]);
		d.deps.clock.advance(3_600_000);
		await cli({}, []);
		expect(await saysNow()).toBe("not_known");
	});

	// Review Focus 4, at the command. Catches: the off worker's passes putting "off" over "on".
	test("an off worker started beside a sending one leaves it on", async () => {
		d = await createDelivery();
		await recordWorker(d.deps, "on", { ok: true });
		const before = await worker();
		d.deps.clock.advance(60_000);
		for (const argv of [[], ["--loop"]])
			expect((await cli({}, argv)).code).toBe(0);
		expect(await worker()).toEqual(before);
	});
});
