// The owner's real Mac behind a FAKE helper process: nothing is moved, typed or opened.
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	MacComputer,
	macStatus,
	screenId,
} from "../../../src/adapters/computer/mac_driver.js";
import type { MacFront } from "../../../src/domain/computer_use/mac_policy.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";

const NOTES: MacFront = {
	pid: 7,
	bundle: "com.apple.Notes",
	app: "Notes",
	title: "List",
	url: "",
	frame: [0, 0, 800, 600],
	secure: false,
	auth_prompt: false,
};
const never = new AbortController().signal;
const allow = () => undefined;
let dir: string;
beforeEach(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "owner-mac-")));
	writeFileSync(
		join(dir, "helper.mjs"),
		`import { appendFileSync, readFileSync } from "node:fs";
const dir = ${JSON.stringify(dir)};
const request = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(dir + "/log", JSON.stringify({ request, env: Object.keys(process.env) }) + "\\n");
const said = JSON.parse(readFileSync(dir + "/state", "utf8"));
process.stdout.write(JSON.stringify(said[request.verb] ?? { ok: true }));
`,
	);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function mac(front: Partial<MacFront>, more: object = {}): MacComputer {
	const now = { ...NOTES, ...front };
	writeFileSync(
		join(dir, "state"),
		JSON.stringify({
			front: { ok: true, front: now },
			read: { ok: true, front: now, lines: ['1. AXButton "Send" at 5,6'] },
			status: { ok: true, trusted: false, responsible: "Terminal" },
			...more,
		}),
	);
	appendFileSync(join(dir, "log"), "");
	return new MacComputer({
		helper: { file: process.execPath, args: [join(dir, "helper.mjs")] },
		own_ports: [4320, 4301],
		return_ms: 0,
	});
}
const log = () =>
	readFileSync(join(dir, "log"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map(
			(line) =>
				JSON.parse(line) as {
					request: Record<string, unknown>;
					env: string[];
				},
		);
const acted = () =>
	log().filter((l) => !["front", "read"].includes(String(l.request.verb)));
const SCREEN = screenId(NOTES);
const CLICK: ComputerAction = {
	name: "click",
	x: 5,
	y: 6,
	element: 'AXButton "Send"',
	screen: SCREEN,
};
const code = (promise: Promise<unknown>) =>
	promise.then(
		() => "done",
		(error: { code?: string }) => error.code,
	);

describe("the owner's Mac", () => {
	test("looking names the screen; the approved act on it reaches the helper, with no secrets in its environment", async () => {
		process.env.ANTHROPIC_API_KEY ??= "";
		const computer = mac({});
		const view = await computer.read(never);
		expect(view).toMatchObject({ screen: SCREEN, title: "Notes: List" });
		expect(view.text).toContain("Send");
		expect(await code(computer.act(CLICK, never, allow))).toBe("done");
		expect(acted()).toHaveLength(1);
		expect(acted()[0]?.request).toEqual({
			verb: "click",
			x: 5,
			y: 6,
			element: 'AXButton "Send"',
			expect: NOTES,
			seen: { point: [], focus: [] },
		});
		for (const { env } of log())
			expect(
				env.filter(
					(n) => !["PATH", "LANG", "__CF_USER_TEXT_ENCODING"].includes(n),
				),
			).toEqual([]);
	});

	const refused: [string, Partial<MacFront>][] = [
		["secure_field", { secure: true }],
		["auth_prompt", { auth_prompt: true }],
		["protected_app", { bundle: "com.apple.systempreferences" }],
		["protected_app", { bundle: "com.apple.SystemSettings" }],
		["protected_app", { bundle: "com.apple.keychainaccess" }],
		["protected_app", { bundle: "com.apple.Passwords" }],
		["protected_app", { bundle: "com.apple.SecurityAgent" }],
		["protected_app", { bundle: "x.y", app: "System Settings" }],
		["own_page", { bundle: "com.apple.Terminal", title: "Nick AI OS owner" }],
		["own_page", { url: "http://127.0.0.1:4320/" }],
		["own_page", { url: "http://localhost:4320/x" }],
		["own_page", { url: "http://127.1:4320/" }],
		["own_page", { url: "http://[::1]:4320/" }],
		["own_page", { url: "http://127.0.0.1:4301/desk" }],
		["own_page", { title: "Assistant - Nick AI OS" }],
		["no_front_window", { bundle: "" }],
	];
	test.each(refused)(
		"%s: an approved act does nothing (%j)",
		async (why, front) => {
			const computer = mac(front);
			const screen = screenId({ ...NOTES, ...front });
			for (const action of [
				{ ...CLICK, screen },
				{ ...CLICK, name: "scroll" as const, screen },
				{ ...CLICK, name: "mouse_move" as const, screen },
				{ name: "type" as const, text: "yes\n", screen },
				{ name: "key" as const, key: "enter", screen },
				{ name: "open_app" as const, app: "Notes", screen },
			])
				expect(await code(computer.act(action, never, allow))).toBe(why);
			expect(
				await code(computer.open("https://example.com/", never, allow)),
			).toBe(why);
			expect(acted()).toEqual([]);
		},
	);

	test("a front the helper did not describe counts as unsafe", async () => {
		const computer = mac({}, { front: { ok: true, front: { pid: 7 } } });
		expect(await code(computer.act(CLICK, never, allow))).toBe("auth_prompt");
		expect(acted()).toEqual([]);
	});

	test.each([
		{ title: "Another" },
		{ pid: 8 },
		{ bundle: "com.apple.mail" },
		{ url: "https://example.com/" },
		{ frame: [1, 0, 800, 600] },
	] as Partial<MacFront>[])(
		"screen_changed since it was approved: %j",
		async (front) => {
			const computer = mac(front);
			expect(await code(computer.act(CLICK, never, allow))).toBe(
				"screen_changed",
			);
			expect(acted()).toEqual([]);
		},
	);

	test("the helper's own last-moment refusal is passed on", async () => {
		for (const why of ["screen_changed", "element_changed", "focus_elsewhere"])
			expect(
				await code(
					mac({}, { click: { ok: false, code: why } }).act(CLICK, never, allow),
				),
			).toBe(why);
	});

	test("the judge sees what is there now, and its no stops the act; a captcha is refused whoever approved", async () => {
		const point = [{ role: "AXButton", texts: ["Send"] }];
		const front = { ok: true, front: NOTES, point, focus: [] };
		const seen: unknown[] = [];
		const judge = (_a: unknown, scene: { point: unknown }) => {
			seen.push(scene.point);
			return "ask_send";
		};
		expect(await code(mac({}, { front }).act(CLICK, never, judge))).toBe(
			"ask_send",
		);
		expect(seen).toEqual([point]);
		expect(acted()).toEqual([]);
		const robot = [{ role: "AXCheckBox", texts: ["I'm not a robot"] }];
		expect(
			await code(
				mac({}, { front: { ...front, point: robot } }).act(CLICK, never, allow),
			),
		).toBe("captcha");
		expect(acted()).toEqual([]);
		await mac({}, { front }).act(CLICK, never, allow);
		expect(acted()[0]?.request.seen).toEqual({ point, focus: [] });
		const address: unknown[] = [];
		await code(
			mac({}).open("https://example.com/a", never, (_a, _s, url) => {
				address.push(url);
				return "ask_send";
			}),
		);
		expect(address).toEqual(["https://example.com/a"]);
		expect(acted()).toHaveLength(1);
	});

	test("its own page is waited out for a moment, never used", async () => {
		const computer = mac({ title: "Assistant - Nick AI OS" });
		Object.assign(computer, {});
		const patient = new MacComputer({
			helper: { file: process.execPath, args: [join(dir, "helper.mjs")] },
			own_ports: [4320],
			return_ms: 20_000,
		});
		const doing = code(patient.act(CLICK, never, allow));
		setTimeout(() => void mac({}), 700);
		expect(await doing).toBe("done");
		expect(acted()).toHaveLength(1);
	});

	test("a click needs a place; typed text is printable; keys and apps are plain names", async () => {
		const computer = mac({});
		const bad: ComputerAction[] = [
			{ name: "click", element: "x", screen: SCREEN },
			{ name: "type", text: "a\u001b[A", screen: SCREEN },
			{ name: "type", text: "", screen: SCREEN },
			{ name: "key", key: "cmd+hyper+q", screen: SCREEN },
			{ name: "key", key: "fn", screen: SCREEN },
			{ name: "screenshot", screen: SCREEN },
		];
		for (const action of bad)
			expect(await code(computer.act(action, never, allow))).toBe("bad_action");
		for (const app of [
			"Keychain Access",
			"System Settings.app",
			"../x",
			"a/b",
			"Passwords",
		])
			expect(
				await code(
					computer.act({ name: "open_app", app, screen: SCREEN }, never, allow),
				),
			).toBe("protected_app");
		expect(acted()).toEqual([]);
		await computer.act(
			{ name: "key", key: "cmd+shift+t", screen: SCREEN },
			never,
			allow,
		);
		expect(acted()[0]?.request).toMatchObject({
			key: "t",
			modifiers: ["cmd", "shift"],
		});
	});

	test("a file is opened only when opening it runs nothing and it is no secret", async () => {
		const computer = mac({});
		const open = (path: string) =>
			code(
				computer.act({ name: "open_file", path, screen: SCREEN }, never, allow),
			);
		const file = (name: string, mode = 0o600) => {
			writeFileSync(join(dir, name), "x");
			chmodSync(join(dir, name), mode);
			return join(dir, name);
		};
		expect(await open(file("plan.txt"))).toBe("done");
		expect(await open(file("x.command"))).toBe("runs_code");
		expect(await open(file("plain", 0o755))).toBe("runs_code");
		expect(await open(file(".env"))).toBe("secret_path");
		symlinkSync(join(dir, ".env"), join(dir, "innocent.txt"));
		expect(await open(join(dir, "innocent.txt"))).toBe("secret_path");
		symlinkSync(join(dir, "x.command"), join(dir, "doc.txt"));
		expect(await open(join(dir, "doc.txt"))).toBe("runs_code");
		expect(await open("relative.txt")).toBe("secret_path");
		expect(await open(join(dir, "missing"))).toBe("not_found");
	});

	test("without permission it says which app to allow and where, and asks macOS for nothing", async () => {
		const computer = mac(
			{},
			{ read: { ok: false, code: "not_trusted", responsible: "Terminal" } },
		);
		await expect(computer.read(never)).rejects.toMatchObject({
			code: "not_trusted",
			help: expect.stringContaining(
				"Allow Terminal in System Settings, Privacy and Security, Accessibility",
			),
		});
		expect(
			macStatus({ file: process.execPath, args: [join(dir, "helper.mjs")] }),
		).toEqual({ built: true, trusted: false, responsible: "Terminal" });
		const source = ["main", "tree"]
			.map((name) => readFileSync(`native/mac_computer/${name}.swift`, "utf8"))
			.join("\n");
		expect(source).not.toMatch(
			/AXIsProcessTrustedWithOptions|kAXTrustedCheckOptionPrompt|tccutil|URLSession|import Network|\.write\(to|createFile|NSAppleScript|Process\(\)/,
		);
	});

	test("not built, a broken helper and a stop are refusals, not acts", async () => {
		const missing = new MacComputer({
			helper: { file: join(dir, "none") },
			own_ports: [],
		});
		expect(await code(missing.read(never))).toBe("not_built");
		mac({});
		writeFileSync(join(dir, "helper.mjs"), "process.stdout.write('nope')");
		const broken = new MacComputer({
			helper: { file: process.execPath, args: [join(dir, "helper.mjs")] },
			own_ports: [],
		});
		expect(await code(broken.act(CLICK, never, allow))).toBe("helper_failed");
		writeFileSync(join(dir, "helper.mjs"), "setTimeout(()=>{}, 60000)");
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 100);
		await expect(broken.act(CLICK, stop.signal, allow)).rejects.toThrow();
		expect(existsSync(join(dir, "helper.mjs"))).toBe(true);
	});
});
