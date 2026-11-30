import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { FolderPhotoStore } from "../../../src/adapters/photos/folder.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { readMultipart } from "../../../src/http/admin/multipart.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import { must } from "../follow_ups/support.js";
import { CONFIG, customer } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(5);

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001", "hex");
const B = "----x1";
const TYPE = `multipart/form-data; boundary=${B}`;
const body = (file: Buffer, stage = "before", caption = "Old <deck>") =>
	Buffer.concat([
		Buffer.from(
			`--${B}\r\nContent-Disposition: form-data; name="photo"; filename="../../x.html"\r\nContent-Type: text/html\r\n\r\n`,
		),
		file,
		Buffer.from(
			`\r\n--${B}\r\nContent-Disposition: form-data; name="stage"\r\n\r\n${stage}\r\n--${B}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n${caption}\r\n--${B}--\r\n`,
		),
	]);

let deps: TestDeps;
let app: FastifyInstance;
let dir: string;
let at: string;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	dir = join(mkdtempSync(join(tmpdir(), "photos-")), "p");
	app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		job_photos: new FolderPhotoStore(dir),
	});
	watch(app);
	const { contact_id } = await customer(deps);
	at = `/jobs/${(await must(createJob(deps, { contact_id }))).job_id}/photos`;
});
afterEach(async () => {
	await app.close();
	await deps.close();
});
const get = (url: string, headers: Record<string, string> = {}) =>
	app.inject({
		method: "GET",
		url,
		headers: { authorization: GOOD_AUTH, ...headers },
	});
const upload = (payload: Buffer, headers: Record<string, string> = {}) =>
	app.inject({
		method: "POST",
		url: at,
		headers: {
			authorization: GOOD_AUTH,
			...OWN_ORIGIN,
			"content-type": TYPE,
			...headers,
		},
		payload,
	});

test("a photo goes up, shows on its own page only, and comes back as its bytes", async () => {
	const up = await upload(body(PNG));
	expect(up.statusCode).toBe(303);
	expect(up.headers.location).toBe(at);
	const page = await get(at);
	expect(page.headers["content-security-policy"]).toContain("img-src 'self'");
	expect(page.body).toContain("Old &lt;deck&gt;");
	const src = /src="(\/job-photos\/[0-9a-f-]{36})"/.exec(page.body)?.[1] ?? "";
	const photo = await get(src);
	expect(photo.headers["content-type"]).toBe("image/png");
	expect(photo.headers["x-content-type-options"]).toBe("nosniff");
	expect(photo.headers["cache-control"]).toBe("no-store");
	expect(photo.headers["content-security-policy"]).toContain(
		"default-src 'none'",
	);
	expect(photo.rawPayload.equals(PNG)).toBe(true);
	/* Any other page still shows no image at all. */
	expect((await get("/jobs")).headers["content-security-policy"]).not.toContain(
		"img-src",
	);
	expect((await app.inject({ method: "GET", url: src })).statusCode).toBe(401);
	expect((await app.inject({ method: "GET", url: at })).statusCode).toBe(401);

	const photo_id = src.slice("/job-photos/".length);
	const act = (name: string, fields: Record<string, string> = {}) =>
		app.inject({
			method: "POST",
			url: `${at}/${photo_id}/${name}`,
			headers: {
				authorization: GOOD_AUTH,
				...OWN_ORIGIN,
				"content-type": "application/x-www-form-urlencoded",
			},
			payload: new URLSearchParams(fields).toString(),
		});
	expect(
		(await act("describe", { stage: "after", caption: "Done" })).statusCode,
	).toBe(303);
	expect((await get(at)).body).toContain("Done");
	expect((await act("publish")).statusCode).toBe(404);
	expect((await act("remove")).statusCode).toBe(303);
	expect((await get(src)).statusCode).toBe(404);
	expect(readdirSync(dir)).toEqual([]);
});

test("refused, and nothing is kept: no login, another site, no photo, a broken form, too much", async () => {
	expect(
		(
			await app.inject({
				method: "POST",
				url: at,
				headers: { "content-type": TYPE },
				payload: body(PNG),
			})
		).statusCode,
	).toBe(401);
	expect(
		(await upload(body(PNG), { "sec-fetch-site": "cross-site" })).statusCode,
	).toBe(403);
	expect((await upload(body(Buffer.from("<svg>")))).statusCode).toBe(422);
	expect((await upload(body(PNG, "soon"))).statusCode).toBe(422);
	expect((await upload(body(PNG).subarray(0, 90))).statusCode).toBe(422);
	expect(
		(await upload(body(Buffer.alloc(9 * 1024 * 1024)))).statusCode,
	).not.toBe(303);
	expect((await get("/job-photos/nope")).statusCode).toBe(404);
	expect((await get("/jobs/nope/photos")).statusCode).toBe(404);
	expect(() => readdirSync(dir)).toThrow();
});

test("the form reader takes one file and short fields, and nothing it does not expect", () => {
	const form = readMultipart(TYPE, body(PNG));
	expect(form?.fields).toEqual({ stage: "before", caption: "Old <deck>" });
	expect(Buffer.from(form?.file ?? []).equals(PNG)).toBe(true);
	const part = (head: string, value: string) =>
		`--${B}\r\nContent-Disposition: form-data; ${head}\r\n\r\n${value}\r\n`;
	const file = part('name="photo"; filename="a"', "x");
	for (const bad of [
		"",
		`--${B}--\r\n`,
		`${part('name="stage"', "x")}--${B}--`,
		`${file}${file}--${B}--`,
		`${file}${part('name="stage"', "a")}${part('name="stage"', "b")}--${B}--`,
		`${file}${part('name="__proto__x!"', "a")}--${B}--`,
		`${file}${part('name="caption"', "x".repeat(2001))}--${B}--`,
		`preamble\r\n${file}--${B}--`,
		file,
	])
		expect(
			readMultipart(TYPE, Buffer.from(bad)),
			bad.slice(0, 60),
		).toBeUndefined();
	for (const type of [
		undefined,
		"text/plain",
		"multipart/form-data",
		`${TYPE}; x=y`,
	])
		expect(readMultipart(type, body(PNG))).toBeUndefined();
});
