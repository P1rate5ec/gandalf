// Photos a visitor sent are seen by whoever is signed in to the inspection UI, and nobody else.
import { expect, test } from "vitest";
import { calls, leadPhotos } from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { fileEstimate } from "../../../src/services/website/estimates.js";
import { MemoryPhotos } from "../../support/memory_photos.js";
import { createTestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(1);

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

test("the call page links each photo; the photo itself needs the login", async () => {
	const services = await createTestDeps();
	const photos = new MemoryPhotos();
	await fileEstimate(
		services,
		{ photos, lexicon: { phrases: ["x"], exclusions: [] } },
		{
			submission_key: "k",
			full_name: "Dana",
			email: "dana@example.com",
			reply_by: "email",
			job_type: "Stairs",
			photos: [PNG],
		},
	);
	const app = buildAdminApp({
		services,
		login: await buildFixtureLogin(),
		photos,
	});
	watch(app);
	const [call] = await services.db.select().from(calls);
	const [photo] = await services.db.select().from(leadPhotos);
	const page = await app.inject({
		url: `/calls/${call?.id}`,
		headers: { authorization: GOOD_AUTH },
	});
	expect(page.body).toContain(`href="/photos/${photo?.id}"`);
	expect(page.body).not.toContain(photo?.fileName);
	expect((await app.inject({ url: `/photos/${photo?.id}` })).statusCode).toBe(
		401,
	);
	const seen = await app.inject({
		url: `/photos/${photo?.id}`,
		headers: { authorization: GOOD_AUTH },
	});
	expect(seen.statusCode).toBe(200);
	expect(seen.headers["content-type"]).toBe("image/png");
	expect(seen.headers["x-content-type-options"]).toBe("nosniff");
	expect(String(seen.headers["content-security-policy"])).toContain("sandbox");
	expect(seen.rawPayload.length).toBe(photo?.bytes);
	for (const id of ["nope", photo?.fileName, services.ids.uuid()])
		expect(
			(
				await app.inject({
					url: `/photos/${id}`,
					headers: { authorization: GOOD_AUTH },
				})
			).statusCode,
		).toBe(404);
	await app.close();
	await services.close();
});
