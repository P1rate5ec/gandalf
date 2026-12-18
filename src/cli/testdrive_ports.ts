import { type ChildProcess, spawnSync } from "node:child_process";
import { createServer } from "node:net";

/**
 * The test drive opens Chrome with the owner's token in the address, so who answers on a port is
 * checked twice: the port is free before anything starts, and whoever listens on it afterwards is
 * the child this run started (or a process of that child), by process id.
 */

const listen = (port: number, host: string): Promise<boolean> =>
	new Promise((done) => {
		const probe = createServer();
		probe.once("error", (e: NodeJS.ErrnoException) =>
			done(e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT"),
		);
		probe.listen({ port, host, exclusive: true }, () =>
			probe.close(() => done(true)),
		);
	});

/** Free on the loopback and on every address: a wildcard listener also takes the loopback. */
export async function portIsFree(port: number): Promise<boolean> {
	return (
		(await listen(port, "127.0.0.1")) &&
		(await listen(port, "0.0.0.0")) &&
		(await listen(port, "::"))
	);
}

/** The first port somebody else holds, named, or undefined when all are free. */
export async function takenPort(
	ports: readonly { readonly name: string; readonly port: number }[],
): Promise<string | undefined> {
	for (const { name, port } of ports)
		if (!(await portIsFree(port)))
			return `port ${port} (${name}) is already in use by another program. Stop that program (${process.platform === "win32" ? `netstat -ano | findstr :${port}` : `lsof -nP -iTCP:${port} -sTCP:LISTEN`} shows it), then start this again.`;
	return undefined;
}

/**
 * How listeners and parents are read on this platform: lsof and ps on macOS and Linux, PowerShell
 * on Windows (one process id per line, and "pid ppid" per line, as lsof -t and ps print them).
 * Each answer is a fixed command with the port as a number; nothing from outside reaches a shell.
 */
export function listenersCommand(
	port: number,
	platform: NodeJS.Platform = process.platform,
): [string, string[]] {
	if (!Number.isInteger(port) || port <= 0 || port > 65_535)
		throw new RangeError(`not a port: ${port}`);
	return platform === "win32"
		? [
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess }`,
				],
			]
		: ["lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"]];
}

export function parentsCommand(
	platform: NodeJS.Platform = process.platform,
): [string, string[]] {
	return platform === "win32"
		? [
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
				],
			]
		: ["ps", ["-axo", "pid=,ppid="]];
}

/** Process ids listening on a TCP port. Empty when nothing does, or when it cannot be told. */
export function listeners(port: number): number[] {
	const [command, args] = listenersCommand(port);
	const seen = spawnSync(command, args, { encoding: "utf8", timeout: 10_000 });
	return (seen.stdout ?? "")
		.split("\n")
		.map(Number)
		.filter((pid) => Number.isInteger(pid) && pid > 0);
}

function parents(): Map<number, number> {
	const [command, args] = parentsCommand();
	const seen = spawnSync(command, args, { encoding: "utf8", timeout: 10_000 });
	const map = new Map<number, number>();
	for (const line of (seen.stdout ?? "").split("\n")) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		if (pid && ppid !== undefined) map.set(pid, ppid);
	}
	return map;
}

/** Whether `pid` is `root` or was started by it, however many steps down. */
export function descends(
	pid: number,
	root: number,
	parent: ReadonlyMap<number, number>,
): boolean {
	const seen = new Set<number>();
	for (
		let at: number | undefined = pid;
		at !== undefined && at > 1;
		at = parent.get(at)
	) {
		if (at === root) return true;
		if (seen.has(at)) return false;
		seen.add(at);
	}
	return false;
}

/** Every process listening on the port belongs to this child; nobody listening is a no. */
export function heldByChild(
	port: number,
	child: Pick<ChildProcess, "pid">,
): boolean {
	const held = listeners(port);
	if (child.pid === undefined || held.length === 0) return false;
	const parent = parents();
	return held.every((pid) => descends(pid, child.pid as number, parent));
}

export interface WaitForChild {
	readonly url: string;
	readonly child: ChildProcess;
	readonly seconds: number;
	readonly stopping: () => boolean;
}

/** Up means: it answers, the child still runs, and the child is who holds the port. */
export async function childIsUp(wait: WaitForChild): Promise<boolean> {
	const port = Number(new URL(wait.url).port);
	const gone = () =>
		wait.child.exitCode !== null || wait.child.signalCode !== null;
	for (let i = 0; i < wait.seconds * 2 && !wait.stopping() && !gone(); i++) {
		try {
			const r = await fetch(wait.url, { signal: AbortSignal.timeout(2_000) });
			await r.body?.cancel();
			if (r.status < 500)
				return heldByChild(port, wait.child) && !gone() && !wait.stopping();
		} catch {
			// not up yet
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	return false;
}
