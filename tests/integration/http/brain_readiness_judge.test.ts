/**
 * K-04 wiring: live calls exist only when both a model and a reply judge are
 * configured. A brain with a model but no judge is not ready and starts no call.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
} from "./brain_support.js";

let fx: BrainFixture;
beforeAll(async () => {
	fx = await createBrainFixture();
});
afterAll(async () => {
	await fx.close();
});

describe("readiness with the reply judge", () => {
	test("with llm set and reply_judge undefined, /readyz is 503 llm_configured: false and a call is 503 llm_not_configured", async () => {
		const noJudge = fx.build({ reply_judge: undefined });
		const ready = await noJudge.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(ready.statusCode).toBe(503);
		expect(ready.json()).toMatchObject({ llm_configured: false });
		const start = await noJudge.inject({
			method: "POST",
			url: "/v1/calls",
			headers: AUTH,
			payload: { provider: "p", provider_call_id: "no-judge" },
		});
		expect(start.statusCode).toBe(503);
		expect(start.json()).toEqual({ code: "llm_not_configured" });
	});

	test("with both llm and reply_judge set, /readyz is ready as today", async () => {
		const ready = await fx.app.inject({
			method: "GET",
			url: "/readyz",
			headers: AUTH,
		});
		expect(ready.statusCode).toBe(200);
		expect(ready.json()).toEqual({
			status: "ready",
			database: "ok",
			llm_configured: true,
		});
	});
});
