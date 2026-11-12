import { test } from "vitest";
import { buildAdminApp } from "../../src/http/admin/app.js";
import { hashNewLogin, SCRYPT_COST } from "../../src/http/admin/login_store.js";
import { basic, createAdminFixture, FIXTURE_PASSWORD, FIXTURE_USER } from "../integration/http/support.js";

// In-process only (Fastify inject); in-memory fixture record at the PRODUCTION scrypt cost.
test("POC2-N1: concurrent wrong-password requests from many addresses queue scrypt work and starve a correct login", async () => {
	const fx = await createAdminFixture();
	try {
		const login = await hashNewLogin(FIXTURE_USER, FIXTURE_PASSWORD, SCRYPT_COST);
		const app = buildAdminApp({ services: fx.deps, login });
		await app.ready();
		const good = basic(FIXTURE_USER, FIXTURE_PASSWORD);
		let t = performance.now();
		await app.inject({ method: "GET", url: "/healthz", remoteAddress: "127.0.0.1", headers: { authorization: good } });
		const baseline = performance.now() - t;
		for (const n of [40, 200]) {
			const rss0 = process.memoryUsage().rss;
			t = performance.now();
			const flood = Array.from({ length: n }, (_, i) =>
				app.inject({ method: "GET", url: "/healthz", remoteAddress: `10.9.${Math.floor(i / 250)}.${i % 250}`, headers: { authorization: basic(FIXTURE_USER, `wrong-${i}-xxxxxxxx`) } }));
			await new Promise((r) => setTimeout(r, 100));
			const g0 = performance.now();
			const legit = app.inject({ method: "GET", url: "/healthz", remoteAddress: "127.0.0.1", headers: { authorization: good } }).then((r) => ({ code: r.statusCode, ms: performance.now() - g0 }));
			const [lr] = await Promise.all([legit, Promise.all(flood)]);
			console.log(`N1 flood=${n} baseline_ok_ms=${baseline.toFixed(0)} legit_status=${lr.code} legit_ms=${lr.ms.toFixed(0)} flood_total_ms=${(performance.now() - t).toFixed(0)} rss_delta_MB=${((process.memoryUsage().rss - rss0) / 1e6).toFixed(0)}`);
		}
		// One address, many parallel attempts: the in-flight bound.
		const same = await Promise.all(Array.from({ length: 30 }, (_, i) => app.inject({ method: "GET", url: "/healthz", remoteAddress: "10.8.0.1", headers: { authorization: basic(FIXTURE_USER, `w${i}-xxxxxxxxxxxx`) } })));
		const codes: Record<number, number> = {};
		for (const r of same) codes[r.statusCode] = (codes[r.statusCode] ?? 0) + 1;
		console.log("N1 one address x30 parallel:", JSON.stringify(codes));
		await app.close();
	} finally { await fx.close(); }
}, 300_000);
