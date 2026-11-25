import { describe, expect, test } from "vitest";
import {
	leadPhotos,
	leads,
	outboundMessages,
} from "../../../../src/db/schema.js";
import { SITE_LIMITS } from "../../../../src/http/site/limits.js";
import {
	HOST,
	ORIGIN,
	SITE_CONFIG,
	type Site,
	site,
	Visitor,
} from "./site_support.js";

const GOOD = {
	job_type: "Stairs",
	location: "12 Elm Street, Guelph",
	timing: "spring",
	details: "Oak.",
	full_name: "Dana Reyes",
	phone: "519 555 0143",
	email: "dana@example.com",
	reply_by: "email",
};
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

async function opened(s: Site, ip?: string) {
	const v = new Visitor(s.app, ip);
	await v.get("/estimate");
	s.services.clock.advance(10_000);
	return v;
}
const count = async (s: Site) =>
	(await s.services.db.select().from(leads)).length;

function multipart(fields: Record<string, string>, files: Buffer[]) {
	const b = "----WebKitFormBoundaryX";
	const parts: Buffer[] = Object.entries(fields).map(([k, v]) =>
		Buffer.from(
			`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
		),
	);
	for (const f of files)
		parts.push(
			Buffer.from(
				`--${b}\r\nContent-Disposition: form-data; name="photos"; filename="IMG.png"\r\nContent-Type: image/png\r\n\r\n`,
			),
			f,
			Buffer.from("\r\n"),
		);
	return {
		body: Buffer.concat([...parts, Buffer.from(`--${b}--\r\n`)]),
		type: `multipart/form-data; boundary=${b}`,
	};
}

describe("the estimate form", () => {
	test("labels, a private cookie, and what is configured to choose from", async () => {
		const s = await site();
		const v = await new Visitor(s.app).get("/estimate");
		expect(v.status).toBe(200);
		expect(String(v.headers["set-cookie"])).toMatch(
			/^visitor=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=86400$/,
		);
		expect(v.body).toContain(">Railings</option>");
		for (const m of v.body.matchAll(
			/<(?:input|textarea|select)[^>]* id="([^"]+)"/g,
		))
			expect(v.body).toContain(`<label for="${m[1]}"`);
	});
	test("https: the cookie is bound to the host and secure", async () => {
		const s = await site({
			...SITE_CONFIG,
			website: { address: "https://northline.example" },
		});
		const v = await new Visitor(s.app).get("/estimate");
		expect(String(v.headers["set-cookie"])).toMatch(
			/^__Host-visitor=.*; Secure$/,
		);
	});
	test("a whole request with photos is filed, and sending it again files nothing more", async () => {
		const s = await site();
		const v = await opened(s);
		const sent = multipart(v.fields(GOOD), [PNG, Buffer.from("not a picture")]);
		await v.postRaw("/estimate", sent.body, sent.type);
		expect(v.status).toBe(200);
		expect(v.body).toContain("We have your request");
		expect(v.body).toContain("1 photo is with your request");
		expect(v.body).toContain("1 file was not kept");
		await v.postRaw("/estimate", sent.body, sent.type);
		expect(v.status).toBe(200);
		expect(await count(s)).toBe(1);
		expect(await s.services.db.select().from(leadPhotos)).toHaveLength(1);
		expect(await s.services.db.select().from(outboundMessages)).toHaveLength(1);
	});
	test("a mistake comes back with everything typed, the error tied to its field, nothing filed", async () => {
		const s = await site();
		const v = await opened(s);
		await v.post(
			"/estimate",
			v.fields({ ...GOOD, email: "no<b>pe", details: 'a "quoted" <i>' }),
		);
		expect(v.status).toBe(422);
		expect(v.body).toContain('role="alert"');
		expect(v.body).toContain('href="#email"');
		expect(v.body).toContain(
			'aria-describedby="email-error" aria-invalid="true"',
		);
		expect(v.body).toContain('value="no&lt;b&gt;pe"');
		expect(v.body).toContain("a &quot;quoted&quot; &lt;i&gt;");
		expect(await count(s)).toBe(0);
		s.services.clock.advance(5_000);
		await v.post("/estimate", v.fields(GOOD));
		expect(v.status).toBe(200);
		expect(await count(s)).toBe(1);
	});
	test("one way to be reached is enough; none is not", async () => {
		const s = await site();
		const v = await opened(s);
		await v.post("/estimate", v.fields({ ...GOOD, phone: "", email: "" }));
		expect(v.status).toBe(422);
		s.services.clock.advance(5_000);
		await v.post(
			"/estimate",
			v.fields({ ...GOOD, email: "", reply_by: "phone" }),
		);
		expect(v.status).toBe(200);
	});
	test("an emergency shows the configured safety words at once", async () => {
		const s = await site();
		const v = await opened(s);
		await v.post("/estimate", v.fields({ ...GOOD, details: "gas leak!" }));
		expect(v.body).toContain('role="alert"');
		expect(v.body).toContain("Request received");
	});
});

describe("spam and forgery", () => {
	test("another visitor's token, no token, no cookie and an old form are refused with the words kept", async () => {
		const s = await site();
		const a = await opened(s);
		const b = await opened(s);
		await b.post("/estimate", a.fields(GOOD));
		expect(b.status).toBe(403);
		expect(b.body).toContain('value="Dana Reyes"');
		await b.post("/estimate", GOOD);
		expect(b.status).toBe(403);
		const bare = new Visitor(s.app);
		await bare.post("/estimate", a.fields(GOOD));
		expect(bare.status).toBe(403);
		s.services.clock.advance(13 * 60 * 60_000);
		await a.post("/estimate", a.fields(GOOD));
		expect(a.status).toBe(403);
		expect(await count(s)).toBe(0);
		// And the page that came back works.
		s.services.clock.advance(5_000);
		await a.post("/estimate", a.fields(GOOD));
		expect(a.status).toBe(200);
	});
	test("too fast, and the field nobody sees", async () => {
		const s = await site();
		const v = await new Visitor(s.app).get("/estimate");
		await v.post("/estimate", v.fields(GOOD));
		expect(v.status).toBe(422);
		s.services.clock.advance(5_000);
		await v.post(
			"/estimate",
			v.fields({ ...GOOD, company_site: "http://spam" }),
		);
		expect(v.status).toBe(422);
		expect(v.body).toContain('value="Dana Reyes"');
		expect(v.body).not.toContain("http://spam");
		expect(await count(s)).toBe(0);
	});
	test("a form from another site is refused before it is read", async () => {
		const s = await site();
		const v = await opened(s);
		await v.post("/estimate", v.fields(GOOD), {
			origin: "https://evil.example",
		});
		expect(v.status).toBe(403);
		await v.post("/estimate", v.fields(GOOD), {
			origin: ORIGIN,
			"sec-fetch-site": "cross-site",
		});
		expect(v.status).toBe(403);
		expect(HOST).toBeDefined();
	});
	test("each address has its limit; another address is still served", async () => {
		const s = await site();
		for (let i = 0; i < SITE_LIMITS.submission.max; i++) {
			const v = await opened(s);
			await v.post("/estimate", v.fields(GOOD));
			expect(v.status).toBe(200);
		}
		const over = await opened(s);
		await over.post("/estimate", over.fields(GOOD));
		expect(over.status).toBe(429);
		expect(over.body).toContain("(519) 555-0110");
		const other = await opened(s, "198.51.100.9");
		await other.post("/estimate", other.fields(GOOD));
		expect(other.status).toBe(200);
	});
	test("behind a proxy the forwarded address counts; without one it is ignored", async () => {
		const s = await site();
		const p = await site(SITE_CONFIG, { behind_proxy: true });
		for (const [which, expected] of [
			[s, 429],
			[p, 200],
		] as const) {
			let last = 0;
			for (let i = 0; i <= SITE_LIMITS.submission.max; i++) {
				const v = await opened(which, "127.0.0.1");
				await v.post("/estimate", v.fields(GOOD), {
					"x-forwarded-for": `203.0.113.${i}`,
				});
				last = v.status;
			}
			expect(last).toBe(expected);
		}
	});
	test("a body over the limit, a broken one and another content type are refused", async () => {
		const s = await site();
		const v = await opened(s);
		await v.postRaw(
			"/estimate",
			Buffer.from("junk"),
			"multipart/form-data; boundary=x",
		);
		expect(v.status).toBe(400);
		await v.postRaw("/estimate", Buffer.from("{}"), "application/json");
		expect([400, 415]).toContain(v.status);
		await v.post("/estimate", { details: "x".repeat(70_000) });
		expect(v.status).toBe(413);
		await v.postRaw(
			"/contact",
			Buffer.from("x"),
			"multipart/form-data; boundary=x",
		);
		expect([404, 415]).toContain(v.status);
	});
});
