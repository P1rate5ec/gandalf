import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerAction } from "../../domain/computer_use/policy.js";
import { checkWebUrl } from "../../domain/owner_agent/web_url.js";
import type { ComputerDriver, ScreenView } from "./port.js";

/**
 * A real browser over the Chrome DevTools Protocol, with Node's own WebSocket and a fresh
 * temporary profile that is deleted afterwards: never the person's own profile, cookies or
 * passwords. Off unless OWNER_AGENT_BROWSER=chrome. Downloads are refused and a page that went
 * to a private address is left.
 */

export interface CdpConnection {
	send(method: string, params?: Record<string, unknown>): Promise<unknown>;
	close(): Promise<void>;
}
export type CdpLauncher = () => Promise<CdpConnection>;

const READ = `(() => {
  const seen = [];
  for (const e of document.querySelectorAll('a,button,input,textarea,select,[role=button]')) {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight) continue;
    if (e.type === 'password') { seen.push('[password field: not for the agent]'); continue; }
    seen.push(e.tagName.toLowerCase() + ' at ' + Math.round(r.x + r.width / 2) + ',' + Math.round(r.y + r.height / 2) + ': ' + (e.innerText || e.placeholder || e.name || '').slice(0, 80));
    if (seen.length >= 120) break;
  }
  return JSON.stringify({ title: document.title, url: location.href, password: document.activeElement && document.activeElement.type === 'password', text: (document.body ? document.body.innerText : '').slice(0, 15000) + '\\n--- controls\\n' + seen.join('\\n') });
})()`;

const KEYS: ReadonlySet<string> = new Set([
	"Enter",
	"Tab",
	"Escape",
	"Backspace",
	"ArrowUp",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"PageUp",
	"PageDown",
]);

export class ChromeDriver implements ComputerDriver {
	readonly kind = "browser" as const;
	readonly #launch: CdpLauncher;
	#connection: Promise<CdpConnection> | undefined;

	constructor(launch: CdpLauncher) {
		this.#launch = launch;
	}

	#cdp(): Promise<CdpConnection> {
		this.#connection ??= this.#launch();
		return this.#connection;
	}

	async #page(): Promise<{
		title: string;
		url: string;
		text: string;
		password: boolean;
	}> {
		const cdp = await this.#cdp();
		const answer = (await cdp.send("Runtime.evaluate", {
			expression: READ,
			returnByValue: true,
		})) as { result?: { value?: string } };
		const page = JSON.parse(answer.result?.value ?? "{}") as {
			title?: string;
			url?: string;
			text?: string;
			password?: boolean;
		};
		const url = page.url ?? "about:blank";
		// A redirect may have gone to this machine or the local network.
		if (url !== "about:blank" && !checkWebUrl(url).ok) {
			await cdp.send("Page.navigate", { url: "about:blank" });
			throw Object.assign(new Error("left a private page"), {
				name: "WorkspaceError",
				code: "private_host",
			});
		}
		return {
			title: page.title ?? "",
			url,
			text: page.text ?? "",
			password: page.password === true,
		};
	}

	async open(url: string): Promise<void> {
		const checked = checkWebUrl(url);
		if (!checked.ok) throw new Error("refused address");
		const cdp = await this.#cdp();
		await cdp.send("Page.navigate", { url: checked.url });
		await new Promise((resolve) => setTimeout(resolve, 1500));
	}

	async read(): Promise<ScreenView> {
		const page = await this.#page();
		return { title: page.title, url: page.url, text: page.text };
	}

	async act(action: ComputerAction): Promise<string> {
		const cdp = await this.#cdp();
		if (action.name === "click") {
			const at = { x: action.x ?? 0, y: action.y ?? 0, button: "left" };
			for (const type of ["mousePressed", "mouseReleased"])
				await cdp.send("Input.dispatchMouseEvent", {
					type,
					clickCount: 1,
					...at,
				});
		} else if (action.name === "type") {
			// Invariant 12: the agent types into no password field.
			if ((await this.#page()).password) return "refused: a password field";
			await cdp.send("Input.insertText", { text: action.text ?? "" });
		} else if (action.name === "key") {
			const key = action.key ?? "";
			if (!KEYS.has(key)) return "refused: that key is not allowed";
			for (const type of ["keyDown", "keyUp"])
				await cdp.send("Input.dispatchKeyEvent", {
					type,
					key,
					...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
				});
		} else return "refused: the browser driver opens no app or file";
		await new Promise((resolve) => setTimeout(resolve, 600));
		const page = await this.#page();
		return `${page.title}\n${page.url}`;
	}

	async close(): Promise<void> {
		const open = this.#connection;
		this.#connection = undefined;
		if (open !== undefined) await (await open).close().catch(() => undefined);
	}
}

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const chromeIsInstalled = (): boolean => existsSync(CHROME);

/** Starts Chrome with a throw-away profile and a scrubbed environment, and attaches to a tab. */
export const launchChrome: CdpLauncher = async () => {
	const profile = await mkdtemp(join(tmpdir(), "owner-browser-"));
	const child = spawn(
		CHROME,
		[
			`--user-data-dir=${profile}`,
			"--remote-debugging-port=0",
			"--remote-allow-origins=http://127.0.0.1",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-extensions",
			"--disable-sync",
			"--disable-background-networking",
			"--use-mock-keychain",
			"--password-store=basic",
			"about:blank",
		],
		{
			env: { PATH: "/usr/bin:/bin", HOME: profile, TMPDIR: profile },
			stdio: "ignore",
			detached: true,
		},
	);
	const stop = async (): Promise<void> => {
		try {
			if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
		} catch {
			// Already gone.
		}
		await rm(profile, { recursive: true, force: true, maxRetries: 5 });
	};
	try {
		const port = await devtoolsPort(profile);
		const targets = (await (
			await fetch(`http://127.0.0.1:${port}/json/list`, {
				signal: AbortSignal.timeout(5000),
			})
		).json()) as { type: string; webSocketDebuggerUrl: string }[];
		const target = targets.find((t) => t.type === "page");
		if (target === undefined) throw new Error("no browser tab");
		const cdp = await connect(target.webSocketDebuggerUrl, stop);
		await cdp.send("Page.enable");
		await cdp
			.send("Browser.setDownloadBehavior", { behavior: "deny" })
			.catch(() => undefined);
		return cdp;
	} catch (error) {
		await stop();
		throw error;
	}
};

async function devtoolsPort(profile: string): Promise<number> {
	for (let i = 0; i < 75; i++) {
		const text = await readFile(
			join(profile, "DevToolsActivePort"),
			"utf8",
		).catch(() => "");
		const port = Number(text.split("\n")[0]);
		if (port > 0) return port;
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	throw new Error("the browser did not start");
}

function connect(
	url: string,
	stop: () => Promise<void>,
): Promise<CdpConnection> {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		let next = 0;
		const waiting = new Map<
			number,
			{ done: (value: unknown) => void; fail: (error: Error) => void }
		>();
		socket.addEventListener("message", (event) => {
			const message = JSON.parse(String(event.data)) as {
				id?: number;
				result?: unknown;
				error?: unknown;
			};
			const call = waiting.get(message.id ?? -1);
			if (call === undefined) return;
			waiting.delete(message.id ?? -1);
			if (message.error === undefined) call.done(message.result);
			else call.fail(new Error("the browser refused"));
		});
		socket.addEventListener("close", () => {
			for (const call of waiting.values())
				call.fail(new Error("the browser closed"));
			waiting.clear();
		});
		socket.addEventListener("error", () => reject(new Error("no browser")));
		socket.addEventListener("open", () =>
			resolve({
				send: (method, params = {}) =>
					new Promise((done, fail) => {
						const id = ++next;
						const timer = setTimeout(() => {
							waiting.delete(id);
							fail(new Error("the browser did not answer"));
						}, 15_000);
						waiting.set(id, {
							done: (value) => {
								clearTimeout(timer);
								done(value);
							},
							fail: (error) => {
								clearTimeout(timer);
								fail(error);
							},
						});
						socket.send(JSON.stringify({ id, method, params }));
					}),
				close: async () => {
					socket.close();
					await stop();
				},
			}),
		);
	});
}
