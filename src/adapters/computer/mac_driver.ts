import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
	type ActScene,
	type SceneElement,
	showsCaptcha,
} from "../../domain/computer_use/act_judge.js";
import {
	isOpenableApp,
	MAC_HELP,
	type MacFront,
	NEVER_OPENED,
	parseKey,
	RUNS_WHEN_OPENED,
	refuseFront,
	refuseLook,
	trustHelp,
} from "../../domain/computer_use/mac_policy.js";
import type { ComputerAction } from "../../domain/computer_use/policy.js";
import { isSecretPath } from "../../domain/owner_agent/paths.js";
import { checkWebUrl } from "../../domain/owner_agent/web_url.js";
import {
	type ActGuard,
	type ComputerDriver,
	ComputerError,
	type ScreenView,
} from "./port.js";

/**
 * The owner's real Mac, through native/mac_computer (Accessibility). One helper process per
 * step, with an empty environment, JSON in and JSON out. Looking is free; an act comes here
 * only under his approval, is judged by `guard` on what is there, and is still refused by mac_policy.ts and by the helper
 * when the window in front is not the one the approved screen showed.
 */

export interface MacHelper {
	readonly file: string;
	readonly args?: readonly string[];
}

export interface MacStatus {
	readonly built: boolean;
	readonly trusted: boolean;
	/** The app macOS would have to allow: the one the server was started from. */
	readonly responsible: string;
}

const ENVIRONMENT = { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" };
const TIMEOUT_MS = 15_000;
const MAX_OUT = 400_000;
/** After a click on Approve the owner has this long to bring the window back. */
const RETURN_MS = 15_000;
const POLL_MS = 500;

/** The whole identity of the screen that was read; an approval names it. */
export function screenId(front: MacFront): string {
	const { pid, bundle, title, url, frame } = front;
	return createHash("sha256")
		.update(JSON.stringify([pid, bundle, title, url, frame]))
		.digest("hex")
		.slice(0, 24);
}

/** Without any prompt: never asks macOS for a permission. */
export function macStatus(helper: MacHelper): MacStatus {
	const none = { built: existsSync(helper.file), trusted: false };
	const run = spawnSync(helper.file, [...(helper.args ?? [])], {
		env: { ...ENVIRONMENT },
		input: JSON.stringify({ verb: "status" }),
		encoding: "utf8",
		timeout: 5000,
	});
	try {
		const said = JSON.parse(run.stdout) as {
			trusted?: unknown;
			responsible?: unknown;
		};
		return {
			...none,
			trusted: said.trusted === true,
			responsible:
				typeof said.responsible === "string"
					? said.responsible.slice(0, 80)
					: "",
		};
	} catch {
		return { ...none, responsible: "" };
	}
}

export interface MacOptions {
	readonly helper: MacHelper;
	/** Ports of pages that approve: the assistant's own and the inspection UI's. */
	readonly own_ports: readonly number[];
	readonly return_ms?: number;
}

type Answer = Record<string, unknown> & { ok?: boolean; code?: string };

export class MacComputer implements ComputerDriver {
	readonly kind = "mac" as const;
	constructor(private readonly options: MacOptions) {}

	async open(url: string, signal: AbortSignal, guard: ActGuard): Promise<void> {
		const checked = checkWebUrl(url);
		if (!checked.ok) throw refused(checked.code);
		const { front, scene } = await this.#ready(signal, {});
		const no = guard({ name: "open_app" }, scene, checked.url);
		if (no !== undefined) throw refused(no);
		await this.#ask(
			{ verb: "open_url", url: checked.url, expect: front },
			signal,
		);
	}

	async read(signal: AbortSignal): Promise<ScreenView> {
		const answer = await this.#ask({ verb: "read" }, signal);
		const front = frontOf(answer);
		const no = refuseLook(front, this.options.own_ports);
		if (no !== undefined) throw refused(no);
		const screen = screenId(front);
		const lines = Array.isArray(answer.lines) ? answer.lines : [];
		return {
			screen,
			title: `${front.app}: ${front.title}`,
			url: front.url === "" ? null : front.url,
			text: lines
				.filter((line): line is string => typeof line === "string")
				.join("\n"),
		};
	}

	async act(
		action: ComputerAction,
		signal: AbortSignal,
		guard: ActGuard,
	): Promise<string> {
		const request = await requestOf(action);
		const { front, scene, raw } = await this.#ready(
			signal,
			"x" in request ? { x: request.x, y: request.y } : {},
		);
		if (action.screen !== screenId(front)) throw refused("screen_changed");
		if (showsCaptcha(scene)) throw refused("captcha");
		// Judged on what is there now; the helper acts only while that is still there.
		const no = guard(action, scene);
		if (no !== undefined) throw refused(no);
		await this.#ask({ ...request, expect: front, seen: raw }, signal);
		return "done; read the screen to see the result";
	}

	async close(): Promise<void> {}

	/** What is in front, once it may be acted on; its own page is waited out, never used. */
	async #ready(
		signal: AbortSignal,
		at: object,
	): Promise<{
		front: MacFront;
		scene: ActScene;
		raw: { point: unknown; focus: unknown };
	}> {
		const end = Date.now() + (this.options.return_ms ?? RETURN_MS);
		for (;;) {
			signal.throwIfAborted();
			const answer = await this.#ask({ verb: "front", ...at }, signal);
			const front = frontOf(answer);
			const no = refuseFront(front, this.options.own_ports);
			if (no === undefined) {
				const { point = [], focus = [] } = answer;
				return {
					front,
					scene: { front, point: chainOf(point), focus: chainOf(focus) },
					raw: { point, focus },
				};
			}
			if (no !== "own_page" || Date.now() >= end) throw refused(no);
			await new Promise((resolve) => setTimeout(resolve, POLL_MS));
		}
	}

	async #ask(request: object, signal: AbortSignal): Promise<Answer> {
		const { helper } = this.options;
		if (!existsSync(helper.file)) throw refused("not_built");
		signal.throwIfAborted();
		const answer = await new Promise<Answer>((resolve, reject) => {
			const child = spawn(helper.file, [...(helper.args ?? [])], {
				env: { ...ENVIRONMENT },
				stdio: ["pipe", "pipe", "ignore"],
			});
			let out = "";
			const kill = () => void child.kill("SIGKILL");
			const timer = setTimeout(kill, TIMEOUT_MS);
			signal.addEventListener("abort", kill, { once: true });
			const done = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", kill);
			};
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				out += chunk;
				if (out.length > MAX_OUT) kill();
			});
			child.stdin.on("error", () => undefined);
			child.on("error", () => {
				done();
				reject(refused("helper_failed"));
			});
			child.on("close", () => {
				done();
				try {
					resolve(JSON.parse(out) as Answer);
				} catch {
					reject(refused("helper_failed"));
				}
			});
			child.stdin.end(JSON.stringify(request));
		});
		signal.throwIfAborted();
		if (answer.ok === true) return answer;
		const code =
			typeof answer.code === "string" && /^[a-z_]{1,40}$/.test(answer.code)
				? answer.code
				: "helper_failed";
		if (code === "not_trusted")
			throw new ComputerError(
				code,
				trustHelp(
					typeof answer.responsible === "string"
						? answer.responsible.slice(0, 80)
						: "",
				),
			);
		throw refused(code);
	}
}

const refused = (code: string): ComputerError =>
	new ComputerError(code, MAC_HELP[code] ?? "");

/** What the helper saw; a shape it should not have is nothing at all, which is never plain. */
function chainOf(raw: unknown): SceneElement[] {
	if (!Array.isArray(raw)) return [];
	const chain: SceneElement[] = [];
	for (const item of raw as Record<string, unknown>[]) {
		if (typeof item?.role !== "string" || !Array.isArray(item.texts)) return [];
		chain.push({
			role: item.role,
			texts: item.texts.filter((t): t is string => typeof t === "string"),
			...(typeof item.url === "string" ? { url: item.url } : {}),
		});
	}
	return chain;
}

/** Anything missing counts as the unsafe answer. */
function frontOf(answer: Answer): MacFront {
	const front = (answer.front ?? {}) as Partial<
		Record<keyof MacFront, unknown>
	>;
	const text = (value: unknown): string =>
		typeof value === "string" ? value : "";
	return {
		pid: typeof front.pid === "number" ? front.pid : 0,
		bundle: text(front.bundle),
		app: text(front.app),
		title: text(front.title),
		url: text(front.url),
		frame: Array.isArray(front.frame) ? front.frame.map(Number) : [],
		secure: front.secure !== false,
		auth_prompt: front.auth_prompt !== false,
	};
}

async function requestOf(
	action: ComputerAction,
): Promise<Record<string, unknown>> {
	const at = () => {
		if (action.x === undefined || action.y === undefined)
			throw refused("bad_action");
		return { x: action.x, y: action.y, element: action.element ?? "" };
	};
	switch (action.name) {
		case "click":
			return { verb: "click", ...at() };
		case "mouse_move":
			return { verb: "move", ...at() };
		case "scroll":
			return { verb: "scroll", ...at(), amount: action.amount ?? -5 };
		case "type": {
			const text = action.text ?? "";
			// Printable text, new lines and tabs only.
			if (text === "" || /[^\P{C}\n\t]/u.test(text))
				throw refused("bad_action");
			return { verb: "type", text };
		}
		case "key": {
			const key = parseKey(action.key ?? "");
			if (key === undefined) throw refused("bad_action");
			return { verb: "key", ...key };
		}
		case "open_app": {
			const app = (action.app ?? "").replace(/\.app$/i, "").trim();
			if (!isOpenableApp(app)) throw refused("protected_app");
			return { verb: "open_app", app, never: NEVER_OPENED };
		}
		case "open_file":
			return { verb: "open_file", path: await openablePath(action.path ?? "") };
		default:
			throw refused("bad_action");
	}
}

/** The real path of a document or folder that opening does not run. */
async function openablePath(path: string): Promise<string> {
	if (!isAbsolute(path) || isSecretPath(path)) throw refused("secret_path");
	const real = await realpath(path).catch(() => {
		throw refused("not_found");
	});
	if (isSecretPath(real)) throw refused("secret_path");
	const info = await stat(real);
	if (
		RUNS_WHEN_OPENED.test(real) ||
		RUNS_WHEN_OPENED.test(path) ||
		!(info.isDirectory() || info.isFile()) ||
		(info.isFile() && (info.mode & 0o111) !== 0)
	)
		throw refused("runs_code");
	return real;
}
