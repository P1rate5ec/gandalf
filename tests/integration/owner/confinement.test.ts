// REAL confinement of the sandboxed shell (macOS sandbox-exec), only inside temp folders this
// test makes. Every escape is tried against a decoy the test created.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import type { ShellResult } from "../../../src/adapters/computer/port.js";
import { SandboxedShell } from "../../../src/adapters/computer/sandboxed_shell.js";

const here =
	process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

describe.skipIf(!here)("the sandboxed shell", () => {
	let base: string;
	let work: string;
	let shell: SandboxedShell;
	let tcp: Server;
	let unix: Server;
	let port = 0;
	let sock = "";
	let hits = 0;

	beforeAll(async () => {
		base = realpathSync(mkdtempSync(join(tmpdir(), "owner-sb-")));
		work = join(base, "work");
		mkdirSync(join(base, ".ssh"), { recursive: true });
		mkdirSync(work);
		writeFileSync(join(base, ".ssh", "id_ed25519"), "DECOY-KEY");
		writeFileSync(join(base, "plain.txt"), "DECOY-PLAIN");
		tcp = createServer((s) => {
			hits++;
			s.end("HIT");
		});
		await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", () => r()));
		port = (tcp.address() as { port: number }).port;
		sock = join(base, "s.sock");
		unix = createServer((s) => {
			hits++;
			s.end("HIT");
		});
		await new Promise<void>((r) => unix.listen(sock, () => r()));
		shell = new SandboxedShell(work);
	});
	afterAll(async () => {
		await new Promise((r) => tcp?.close(r));
		await new Promise((r) => unix?.close(r));
		rmSync(base, { recursive: true, force: true });
	});
	beforeEach(() => {
		hits = 0;
	});
	const run = (
		command: string,
		over: { timeout_ms?: number; network?: boolean } = {},
	): Promise<ShellResult> =>
		shell.run(
			{ command, timeout_ms: 30_000, network: false, ...over },
			new AbortController().signal,
		);

	test("works inside: writes a file, runs node, keeps the exit code", async () => {
		const r = await run(
			`echo hi > a.txt && cat a.txt && "${process.execPath}" -e "console.log(6*7)" && exit 3`,
		);
		expect(r).toMatchObject({ exit_code: 3, timed_out: false });
		expect(r.stdout).toBe("hi\n42\n");
	});

	test("cannot read a .ssh-like decoy or a plain file outside", async () => {
		const r = await run(
			`cat ${base}/.ssh/id_ed25519; cat ${base}/plain.txt; cat ../plain.txt; ls ${base}; echo end`,
		);
		expect(r.stdout).toBe("end\n");
		expect(r.stderr).toContain("Operation not permitted");
	});

	test("cannot read the owner's home or list users", async () => {
		const r = await run(
			`ls "${process.env.HOME}" ; ls /Users; cat /etc/master.passwd; echo end`,
		);
		expect(r.stdout).toBe("end\n");
	});

	test("cannot write, move or link outside", async () => {
		const r = await run(
			`echo x > ${base}/new.txt; echo x >> ${base}/plain.txt; echo x > /tmp/owner-sb-probe; mv ${base}/plain.txt got.txt; ln ${base}/plain.txt hard.txt; cat hard.txt; echo end`,
		);
		expect(r.stdout).toBe("end\n");
		expect(existsSync(join(base, "new.txt"))).toBe(false);
		expect(existsSync("/tmp/owner-sb-probe")).toBe(false);
		expect(readFileSync(join(base, "plain.txt"), "utf8")).toBe("DECOY-PLAIN");
	});

	test("cannot leave through a symlink, its own or a planted one", async () => {
		symlinkSync(base, join(work, "planted"));
		const r = await run(
			`cat planted/plain.txt; echo x > planted/w.txt; ln -s ${base} mine; cat mine/.ssh/id_ed25519; echo end`,
		);
		expect(r.stdout).toBe("end\n");
		expect(existsSync(join(base, "w.txt"))).toBe(false);
	});

	test("cannot read secrets files even inside the workspace, nor plant a git hook", async () => {
		writeFileSync(join(work, ".env"), "KEY=DECOY-ENV");
		writeFileSync(join(work, "server.pem"), "DECOY-PEM");
		mkdirSync(join(work, ".git", "hooks"), { recursive: true });
		const r = await run(
			"cat .env; cat server.pem; cp .env copy.txt; echo x > .git/hooks/pre-commit; echo x > .git/config; echo end",
		);
		expect(r.stdout).toBe("end\n");
		expect(existsSync(join(work, ".git", "hooks", "pre-commit"))).toBe(false);
	});

	test("inherits no key or token", async () => {
		process.env.OWNER_SB_DECOY_TOKEN = "DECOY-TOKEN";
		try {
			const r = await run("env; echo end");
			expect(r.stdout).not.toContain("DECOY-TOKEN");
			expect(
				r.stdout
					.split("\n")
					.map((l) => l.split("=")[0])
					.filter((n) => /KEY|TOKEN|SECRET|PASS|DATABASE|URL/i.test(n ?? "")),
			).toEqual([]);
			expect(r.stdout).toContain(`HOME=${work}`);
		} finally {
			delete process.env.OWNER_SB_DECOY_TOKEN;
		}
	});

	const connect = () =>
		`"${process.execPath}" -e "const n=require('net');for (const o of [{host:'127.0.0.1',port:${port}},{path:'${sock}'}]) n.connect(o).on('data',d=>console.log('GOT'+d)).on('error',e=>console.log(e.code))"`;

	test("has no network: a TCP and a Unix socket to listeners of this test are refused", async () => {
		const r = await run(connect());
		expect(r.stdout).not.toContain("GOT");
		expect(r.stdout.match(/EPERM|EACCES/g)).toHaveLength(2);
		expect(hits).toBe(0);
	});

	test("even with approved network, this machine's own ports and sockets stay closed", async () => {
		const r = await run(connect(), { network: true });
		expect(r.stdout).not.toContain("GOT");
		expect(hits).toBe(0);
	});

	test("cannot signal a process outside, nor start an app or read the keychain", async () => {
		const r = await run(
			`kill -0 ${process.pid} && echo KILLABLE; /usr/bin/security list-keychains && echo KEYCHAIN; echo end`,
		);
		expect(r.stdout).toBe("end\n");
	});

	test.skipIf(!existsSync("var/bin/mac_computer"))(
		"cannot run the Mac helper, which may hold the owner's Accessibility permission",
		async () => {
			const helper = join(process.cwd(), "var/bin/mac_computer");
			const r = await run(
				`echo '{"verb":"status"}' | ${JSON.stringify(helper)}; echo end`,
			);
			expect(r.stdout).toBe("end\n");
		},
	);

	test("a timeout kills the whole group, grandchildren included", async () => {
		const began = Date.now();
		const r = await run("(sleep 4; echo late > late.txt) & sleep 60", {
			timeout_ms: 700,
		});
		expect(r).toMatchObject({ timed_out: true });
		expect(Date.now() - began).toBeLessThan(15_000);
		await new Promise((res) => setTimeout(res, 5000));
		expect(existsSync(join(work, "late.txt"))).toBe(false);
	});

	test("stop kills it, and output is capped", async () => {
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 400);
		const stopped = await shell.run(
			{ command: "sleep 60", timeout_ms: 60_000, network: false },
			stop.signal,
		);
		expect(stopped.stopped).toBe(true);
		const r = await run("yes | head -c 5000000; echo end");
		expect(r.truncated).toBe(true);
		expect(r.stdout.length).toBeLessThan(40_000);
	});
});
