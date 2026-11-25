import { expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { ComputerDesk } from "../../../src/services/computer_use/desk.js";
import { createTestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";

/* R-2: what waits for a yes on the Computer page is shown exactly as stored. */

test("an app and a key are shown as the agent named them; only our own action is put in words", async () => {
	const deps = await createTestDeps();
	const desk = new ComputerDesk(() => deps.clock.now().getTime());
	const session = desk.start({
		label: "the demo_desk task",
		allow: ["open_app", "key", "click", "screenshot"],
	});
	if ("error" in session) throw new Error(session.error);
	for (const action of [
		{ name: "open_app", app: "my_app" },
		{ name: "open_app", app: "my app" },
		{ name: "open_app", app: "left_click" },
		{ name: "key", key: "ctrl_l" },
		{ name: "click", x: 3, y: 4 },
	] as const)
		desk.request(session.id, action);
	const app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		desk,
	});
	const page = await app.inject({
		url: "/desk",
		headers: { authorization: GOOD_AUTH },
	});
	const asked = [
		...page.body.matchAll(
			/<p><b>([^<]*)<\/b><\/p><p class="hint">the demo_desk task<\/p>\n<form/g,
		),
	].map((m) => m[1]);
	expect(asked).toEqual([
		"open app my_app",
		"open app my app",
		"open app left_click",
		"key ctrl_l",
		"click 3,4",
	]);
	expect(page.body).toContain("Open app, key, click, screenshot");
	await app.close();
	await deps.close();
});
