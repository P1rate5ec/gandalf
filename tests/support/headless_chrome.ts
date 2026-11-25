import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromeIsInstalled } from "../../src/adapters/computer/chrome_driver.js";

/*
 * A headless Chrome for layout tests: no window, a throw-away profile deleted afterwards, a
 * scrubbed environment and no network (every host name resolves to nothing). It opens `file:`
 * pages the tests wrote; it is never the person's own browser.
 */

export interface Chrome {
	send(method: string, params?: Record<string, unknown>): Promise<unknown>;
	evaluate<T>(expression: string): Promise<T>;
	/** Opens a local file and waits until it has loaded. */
	open(file: string): Promise<void>;
	close(): Promise<void>;
}

export { chromeIsInstalled };

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function devtoolsPort(profile: string): Promise<number> {
	for (let i = 0; i < 300; i++) {
		const text = await readFile(
			join(profile, "DevToolsActivePort"),
			"utf8",
		).catch(() => "");
		const port = Number(text.split("\n")[0]);
		if (port > 0) return port;
		await pause(200);
	}
	throw new Error("the browser did not start");
}

async function pageSocket(port: number): Promise<string> {
	for (let i = 0; i < 100; i++) {
		const targets = (await fetch(`http://127.0.0.1:${port}/json/list`, {
			signal: AbortSignal.timeout(5000),
		})
			.then((r) => r.json())
			.catch(() => [])) as { type: string; webSocketDebuggerUrl: string }[];
		const target = targets.find((t) => t.type === "page");
		if (target !== undefined) return target.webSocketDebuggerUrl;
		await pause(200);
	}
	throw new Error("no browser tab");
}

function connect(url: string): Promise<{
	send: Chrome["send"];
	end(): void;
}> {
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
				error?: { message?: string };
			};
			const call = waiting.get(message.id ?? -1);
			if (call === undefined) return;
			waiting.delete(message.id ?? -1);
			if (message.error === undefined) call.done(message.result);
			else call.fail(new Error(message.error.message ?? "refused"));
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
						waiting.set(id, { done, fail });
						socket.send(JSON.stringify({ id, method, params }));
					}),
				end: () => socket.close(),
			}),
		);
	});
}

export async function openHeadlessChrome(): Promise<Chrome> {
	if (!existsSync(CHROME)) throw new Error("Chrome is not installed");
	const profile = await mkdtemp(join(tmpdir(), "nick-layout-chrome-"));
	const child = spawn(
		CHROME,
		[
			"--headless=new",
			`--user-data-dir=${profile}`,
			"--remote-debugging-port=0",
			"--remote-allow-origins=http://127.0.0.1",
			"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-extensions",
			"--disable-sync",
			"--disable-background-networking",
			"--disable-component-update",
			"--use-mock-keychain",
			"--password-store=basic",
			"--hide-scrollbars",
			"about:blank",
		],
		{
			env: { PATH: "/usr/bin:/bin", HOME: profile, TMPDIR: profile },
			stdio: "ignore",
			detached: true,
		},
	);
	// Only this process group: the browser started two lines up.
	const kill = () => {
		try {
			if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	};
	process.once("exit", kill);
	const stop = async () => {
		process.off("exit", kill);
		kill();
		await rm(profile, { recursive: true, force: true, maxRetries: 10 });
	};
	try {
		const cdp = await connect(await pageSocket(await devtoolsPort(profile)));
		await cdp.send("Page.enable");
		const evaluate = async <T>(expression: string): Promise<T> => {
			const answer = (await cdp.send("Runtime.evaluate", {
				expression,
				returnByValue: true,
				awaitPromise: true,
			})) as {
				result?: { value?: T };
				exceptionDetails?: { exception?: { description?: string } };
			};
			if (answer.exceptionDetails !== undefined)
				throw new Error(
					answer.exceptionDetails.exception?.description ?? "page error",
				);
			return answer.result?.value as T;
		};
		return {
			send: cdp.send,
			evaluate,
			open: async (file) => {
				const url = `file://${file}`;
				await cdp.send("Page.navigate", { url });
				for (let i = 0; i < 600; i++) {
					const ready = await evaluate<boolean>(
						`document.readyState === "complete" && location.href.endsWith(${JSON.stringify(encodeURI(file))})`,
					).catch(() => false);
					if (ready) return;
					await pause(25);
				}
				throw new Error(`not loaded: ${url}`);
			},
			close: async () => {
				cdp.end();
				await stop();
			},
		};
	} catch (error) {
		await stop();
		throw error;
	}
}
