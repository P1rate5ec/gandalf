// Lane pushvoice (D-158): the Expo push service adapter, against a fake fetch. No network.
import { describe, expect, it } from "vitest";
import {
	ExpoPushSender,
	expoMessage,
} from "../../../../src/adapters/push/expo.js";
import { FakePushSender } from "../../../../src/adapters/push/fake.js";
import {
	type PushMessage,
	PushUnavailable,
	pushErrorCode,
} from "../../../../src/adapters/push/port.js";

const TOKEN = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const ACCESS = "expo-access-token-for-tests-only-0123456789";

const message = (urgent: boolean): PushMessage => ({
	to: TOKEN,
	title: "Gandalf",
	body: "2 things need you.",
	urgent,
	ttl_seconds: 3_600,
	badge: 2,
	...(urgent ? { link: { tab: "alerts", id: "a1" } } : { collapse_id: "c" }),
});

type Call = { url: string; init: RequestInit };
function fake(answer: (call: Call) => Response) {
	const calls: Call[] = [];
	const fetchImpl = (async (url: string, init: RequestInit) => {
		const call = { url, init };
		calls.push(call);
		return answer(call);
	}) as unknown as typeof fetch;
	return { calls, fetchImpl };
}
const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status });

describe("the Expo push message", () => {
	it("is time-sensitive, high priority and on the urgent channel only when urgent", () => {
		expect(expoMessage(message(true))).toEqual({
			to: TOKEN,
			title: "Gandalf",
			body: "2 things need you.",
			data: { v: 1, urgent: true, link: { tab: "alerts", id: "a1" } },
			sound: "default",
			priority: "high",
			interruptionLevel: "time-sensitive",
			channelId: "urgent",
			ttl: 3_600,
			badge: 2,
		});
		expect(expoMessage(message(false))).toMatchObject({
			priority: "default",
			interruptionLevel: "active",
			channelId: "default",
			collapseId: "c",
			data: { v: 1, urgent: false },
		});
	});
});

describe("the Expo push sender", () => {
	it("sends to the push endpoint, with the access token as a header only when set", async () => {
		const { calls, fetchImpl } = fake(() =>
			json({ data: [{ status: "ok", id: "r-1" }] }),
		);
		const withToken = new ExpoPushSender({ accessToken: ACCESS, fetchImpl });
		expect(await withToken.send([message(true)])).toEqual([
			{ ok: true, id: "r-1" },
		]);
		const without = new ExpoPushSender({ fetchImpl });
		await without.send([message(false)]);
		expect(calls[0]?.url).toBe("https://exp.host/--/api/v2/push/send");
		expect(calls[0]?.url).not.toContain(ACCESS);
		const headers = (n: number) =>
			calls[n]?.init.headers as Record<string, string>;
		expect(headers(0).authorization).toBe(`Bearer ${ACCESS}`);
		expect(headers(1).authorization).toBeUndefined();
		expect(calls[0]?.init.redirect).toBe("error");
		expect(JSON.parse(String(calls[0]?.init.body))).toHaveLength(1);
	});

	it("reads each ticket: ok, a dead device, another error", async () => {
		const { fetchImpl } = fake(() =>
			json({
				data: [
					{ status: "ok", id: "r-1" },
					{
						status: "error",
						message: "not registered",
						details: { error: "DeviceNotRegistered" },
					},
					{
						status: "error",
						message: "x",
						details: { error: "Message Too Big!" },
					},
				],
			}),
		);
		const sender = new ExpoPushSender({ fetchImpl });
		expect(
			await sender.send([message(true), message(false), message(false)]),
		).toEqual([
			{ ok: true, id: "r-1" },
			{ ok: false, dead: true, error: "DeviceNotRegistered" },
			{ ok: false, dead: false, error: "unknown" },
		]);
	});

	it("a whole request that fails: 429 and 5xx may be retried, a refused access token may not", async () => {
		for (const [status, retry] of [
			[429, true],
			[503, true],
		] as const) {
			const { fetchImpl } = fake(() => json({}, status));
			const error = await new ExpoPushSender({ fetchImpl })
				.send([message(true)])
				.catch((e) => e);
			expect(error).toBeInstanceOf(PushUnavailable);
			expect(error).toMatchObject({ retry, code: `http_${status}` });
		}
		const { fetchImpl } = fake(() =>
			json({ errors: [{ code: "UNAUTHORIZED", message: "no" }] }, 401),
		);
		const refused = await new ExpoPushSender({ accessToken: ACCESS, fetchImpl })
			.send([message(true)])
			.catch((e) => e);
		expect(refused).toMatchObject({ retry: false, code: "UNAUTHORIZED" });
		expect(String(refused.message)).not.toContain(ACCESS);
		const down = fake(() => {
			throw new Error(`network ${ACCESS}`);
		});
		const offline = await new ExpoPushSender({
			accessToken: ACCESS,
			fetchImpl: down.fetchImpl,
		})
			.send([message(true)])
			.catch((e) => e);
		expect(offline).toMatchObject({ code: "network", retry: true });
		expect(String(offline.message)).not.toContain(ACCESS);
	});

	it("a short answer (fewer tickets than messages) is not trusted", async () => {
		const { fetchImpl } = fake(() => json({ data: [] }));
		await expect(
			new ExpoPushSender({ fetchImpl }).send([message(true)]),
		).rejects.toBeInstanceOf(PushUnavailable);
	});

	it("more than 100 messages or 1000 receipt ids are refused before sending", async () => {
		const { calls, fetchImpl } = fake(() => json({ data: [] }));
		const sender = new ExpoPushSender({ fetchImpl });
		await expect(
			sender.send(Array.from({ length: 101 }, () => message(false))),
		).rejects.toMatchObject({
			retry: false,
		});
		await expect(
			sender.receipts(Array.from({ length: 1001 }, (_, i) => `r${i}`)),
		).rejects.toMatchObject({
			retry: false,
		});
		expect(calls).toHaveLength(0);
	});

	it("reads receipts: ok, dead, and ids with none yet left out", async () => {
		const { calls, fetchImpl } = fake(() =>
			json({
				data: {
					"r-1": { status: "ok" },
					"r-2": { status: "error", details: { error: "DeviceNotRegistered" } },
					"r-3": { status: "error", details: { error: "MessageRateExceeded" } },
				},
			}),
		);
		const got = await new ExpoPushSender({ fetchImpl }).receipts([
			"r-1",
			"r-2",
			"r-3",
			"r-4",
		]);
		expect(calls[0]?.url).toBe("https://exp.host/--/api/v2/push/getReceipts");
		expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
			ids: ["r-1", "r-2", "r-3", "r-4"],
		});
		expect(Object.fromEntries(got)).toEqual({
			"r-1": { ok: true },
			"r-2": { ok: false, dead: true, error: "DeviceNotRegistered" },
			"r-3": { ok: false, dead: false, error: "MessageRateExceeded" },
		});
	});

	it("error codes are kept only as letters and underscores", () => {
		expect(pushErrorCode("InvalidCredentials")).toBe("InvalidCredentials");
		expect(pushErrorCode("bad code; drop")).toBe("unknown");
		expect(pushErrorCode(42)).toBe("unknown");
	});
});

describe("the fake push sender", () => {
	it("counts ids, keeps what it was given, and fails as told", async () => {
		const fake = new FakePushSender();
		fake.deadAtSend.add(TOKEN);
		expect(await fake.send([message(true)])).toEqual([
			{ ok: false, dead: true, error: "DeviceNotRegistered" },
		]);
		fake.down = new PushUnavailable("http_503", true);
		await expect(fake.send([message(true)])).rejects.toBeInstanceOf(
			PushUnavailable,
		);
		expect(fake.sent).toHaveLength(1);
	});
});
