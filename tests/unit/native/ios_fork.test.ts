// The owner phone app, forked from Handby's iOS app (docs/superpowers/plans/2026-11-30-owner-phone-app.md,
// Tasks 1, 2, 8 and 9). This Mac cannot build iOS (Command Line Tools only), so these checks read the files:
// provenance, one naming file, no card entry, no LiveKit, the pinned platform, and a Codemagic file that
// builds unsigned on a lane push and holds no ids or secrets. The Swift itself is tested by XCTest on
// Codemagic (`ios-test`).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const IOS = join(ROOT, "native", "ios");
const CODEMAGIC = join(ROOT, "codemagic.yaml");
/** The only files that may name the upstream project. */
const PROVENANCE_FILES = new Set(["LICENSE", "NOTICE", "PROVENANCE.md"]);

/** The app's files as git sees them (tracked, or new and not ignored): a locally generated `.xcodeproj`
 * (ignored in `.gitignore`) is neither checked nor counted. */
function filesUnder(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const listed = spawnSync(
		"git",
		[
			"ls-files",
			"-z",
			"--cached",
			"--others",
			"--exclude-standard",
			"--",
			relative(ROOT, dir),
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	expect(listed.status, listed.stderr).toBe(0);
	return listed.stdout
		.split("\0")
		.filter((name) => name !== "")
		.map((name) => join(ROOT, name))
		.filter((path) => existsSync(path) && statSync(path).isFile());
}

/** `import LiveKit` in any form: attributes (`@preconcurrency`, `@_exported`) and kinds (`import struct LiveKit.X`). */
const LIVEKIT_IMPORT =
	/^\s*(@\w+\s+)*import\s+((typealias|struct|class|enum|protocol|let|var|func)\s+)?LiveKit\b/m;

const rel = (path: string) => relative(IOS, path);
const read = (path: string) => readFileSync(path, "utf8");
const swiftFiles = () => filesUnder(IOS).filter((f) => f.endsWith(".swift"));
const projectYml = () => read(join(IOS, "project.yml"));

type Workflow = {
	triggering?: { events?: string[]; branch_patterns?: { pattern: string }[] };
	when?: { changeset?: { includes?: string[] } };
	artifacts?: string[];
	integrations?: { app_store_connect?: unknown };
	environment?: Record<string, unknown>;
	scripts?: { name?: string; script?: string }[];
	publishing?: Record<string, unknown>;
};
const workflows = () =>
	(parse(read(CODEMAGIC)) as { workflows: Record<string, Workflow> }).workflows;
const scriptText = (w: Workflow) =>
	(w.scripts ?? []).map((s) => s.script ?? "").join("\n");

describe("the iOS fork (native/ios)", () => {
	it("has the licence, notice and provenance", () => {
		for (const name of PROVENANCE_FILES)
			expect(existsSync(join(IOS, name)), name).toBe(true);
		expect(read(join(IOS, "LICENSE"))).toContain("Apache License");
		const notice = read(join(IOS, "NOTICE"));
		expect(notice).toContain("Peeyush Meher");
		expect(notice).toContain("ddb3507");
		expect(notice).toContain("github.com/Peeyushmeher/handby");
	});

	it("names the product in one place", () => {
		const files = filesUnder(IOS);
		expect(files.length).toBeGreaterThan(0);
		const named = files.filter(
			(f) =>
				!PROVENANCE_FILES.has(rel(f)) &&
				(/handby|bossvoice/i.test(rel(f)) || /handby|bossvoice/i.test(read(f))),
		);
		expect(named.map(rel)).toEqual([]);

		const naming = read(join(IOS, "naming.env"));
		expect(naming).toMatch(/^APP_NAME=Nick$/m);
		expect(naming).toMatch(/^APP_SLUG=nick$/m);
		expect(naming).toMatch(/^BUNDLE_ID=com\.example\.nick$/m);
		// project.yml reads the three names; the bundle id is written nowhere else.
		const yml = projectYml();
		for (const v of ["APP_NAME", "APP_SLUG", "BUNDLE_ID"])
			expect(yml).toContain(`\${${v}}`);
		const bundleElsewhere = files.filter(
			(f) =>
				!["naming.env", "PROVENANCE.md"].includes(rel(f)) &&
				read(f).includes("com.example.nick"),
		);
		expect(bundleElsewhere.map(rel)).toEqual([]);
	});

	it("marks every changed upstream file (Apache-2.0 section 4(b))", () => {
		// PROVENANCE.md's "Files taken" table: every file here that is not "Unchanged" says it was modified.
		const rows = read(join(IOS, "PROVENANCE.md"))
			.split("\n")
			.map((line) => /^\| `[^`]+` \| `([^`]+)` \| (.+) \|$/.exec(line))
			.filter((m): m is RegExpExecArray => m !== null);
		const changed = rows
			.filter(
				([, here, change]) =>
					!here.endsWith("/") && !change.startsWith("Unchanged"),
			)
			.map(([, here]) => here);
		expect(changed.length).toBeGreaterThan(20);
		const unmarked = [...changed, "../../codemagic.yaml"].filter(
			(here) =>
				!read(join(IOS, here)).includes(
					"Modified by gandalf contributors, 2026-11-30",
				),
		);
		expect(unmarked).toEqual([]);
	});

	it("produces the Nick targets and the nick:// scheme", () => {
		const spec = parse(projectYml()) as {
			targets: Record<string, unknown>;
		};
		expect(Object.keys(spec.targets).sort()).toEqual([
			"Nick",
			"NickTests",
			"NickWidgets",
		]);
		for (const dir of ["Nick", "NickTests", "NickWidgets"])
			expect(existsSync(join(IOS, dir)), dir).toBe(true);
		// The URL scheme is APP_SLUG (naming.env): nick://
		const plist = read(join(IOS, "Nick", "Info.plist"));
		expect(plist).toContain("<string>$(APP_SLUG)</string>");
		expect(projectYml()).toMatch(/APP_SLUG: \$\{APP_SLUG\}/);
	});

	it("keeps no card entry and no Handby-only paths", () => {
		const files = filesUnder(IOS);
		expect(swiftFiles().length).toBeGreaterThan(0);
		expect(files.filter((f) => /cardentry/i.test(f)).map(rel)).toEqual([]);
		// Invariant 6 (no card entry at all), and the paths the spec leaves behind:
		// handoff to the computer's speaker, teach-a-task, the voice picker, several computers.
		const banned =
			/cardLuhnOK|CardEntryView|sendCard|card_nonce|phone_card|phoneCard|cardAllowed|HandoffState|handoffPacket|learnPacket|func teach|voicePacket|assistantVoices|PairingBook|func switchTo/;
		const hits = swiftFiles().filter((f) => banned.test(read(f)));
		expect(hits.map(rel)).toEqual([]);
	});

	it("has no LiveKit", () => {
		// Spec D2: HTTPS turns through one VoiceTransport, not LiveKit.
		expect(projectYml()).not.toMatch(/livekit/i);
		for (const form of [
			"import LiveKit",
			"@preconcurrency import LiveKit",
			"  @_exported import LiveKit",
			"import struct LiveKit.Room",
		])
			expect(LIVEKIT_IMPORT.test(form), form).toBe(true);
		expect(LIVEKIT_IMPORT.test("import LiveKitten")).toBe(false);
		const imports = swiftFiles().filter((f) => LIVEKIT_IMPORT.test(read(f)));
		expect(imports.map(rel)).toEqual([]);
		// No Swift package pulls it (or anything) in behind project.yml's back.
		expect(
			filesUnder(IOS)
				.filter((f) => /(^|\/)Package\.(swift|resolved)$/.test(f))
				.map(rel),
		).toEqual([]);
	});

	it("talks to the server through one VoiceTransport, with a fake for tests", () => {
		const seam = read(join(IOS, "Nick", "VoiceTransport.swift"));
		for (const line of [
			"protocol VoiceTransport: AnyObject {",
			"func connect(base: URL, secret: String) async throws",
			"func setCredentials(base: URL?, secret: String?)",
			"func pair(_ q: PairPayload, deviceName: String, key: PhoneKey?) async throws -> Pairing",
			"func registerKey(_ key: PhoneKey) async throws",
			"func sendUtterance(wav: Data) async throws -> Heard",
			"func sendText(_ text: String) async throws -> String",
			"func events() -> AsyncThrowingStream<PhoneEvent, Error>",
			"func fetchSpeech(turnID: String) async throws -> Data",
			"func fetchFile(id: String) async throws -> Data",
			"func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws",
			"func stop() async throws",
			"func resume(keyID: String, signature: Data) async throws",
		])
			expect(seam).toContain(line);
		expect(seam).toMatch(/enum PhoneEvent\b/);
		expect(read(join(IOS, "NickTests", "FakeTransport.swift"))).toMatch(
			/final class FakeTransport: VoiceTransport/,
		);
		expect(read(join(IOS, "NickTests", "VoiceSessionTests.swift"))).toContain(
			"FakeTransport()",
		);
		// Task 10: the Stop button and "stop stop stop" are tested against the fake.
		const stop = read(join(IOS, "NickTests", "StopTests.swift"));
		expect(stop).toContain("FakeTransport()");
		expect(stop).toContain("isStopPhrase");
		expect(read(join(IOS, "Nick", "NickApp.swift"))).toContain(
			"session.showsStop",
		);
		// Task 8: the app's transport is HTTPSTransport, tested against URLProtocol stubs.
		expect(read(join(IOS, "Nick", "HTTPSTransport.swift"))).toMatch(
			/final class HTTPSTransport: VoiceTransport\b/,
		);
		expect(read(join(IOS, "NickTests", "HTTPSTransportTests.swift"))).toContain(
			"URLProtocol",
		);
		// The session reaches the network only through the transport.
		const session = read(join(IOS, "Nick", "VoiceSession.swift"));
		expect(session).toContain("transport: VoiceTransport");
		expect(session).toContain("transport: HTTPSTransport()");
		expect(session).not.toMatch(
			/\bRoom\(|localParticipant|URLSession\.shared\.data/,
		);
	});

	it("pins the platform", () => {
		const spec = parse(projectYml()) as {
			options: { deploymentTarget: { iOS: unknown } };
			settings: { base: Record<string, unknown> };
		};
		expect(spec.options.deploymentTarget.iOS).toBe("18.0");
		expect(spec.settings.base.TARGETED_DEVICE_FAMILY).toBe("1");
		expect(spec.settings.base.SWIFT_VERSION).toBe("5.0");
		// XcodeGen makes the project; none is committed, and a local one is ignored.
		expect(filesUnder(IOS).filter((f) => f.includes(".xcodeproj"))).toEqual([]);
		expect(read(join(ROOT, ".gitignore"))).toMatch(
			/^native\/ios\/\*\.xcodeproj\/?$/m,
		);
	});
});

describe("codemagic.yaml", () => {
	it("builds on codemagic without secrets in the file", () => {
		const w = workflows();
		expect(Object.keys(w).sort()).toEqual(["ios-test", "ios-testflight"]);

		const test = w["ios-test"] as Workflow;
		expect(test.triggering?.events).toEqual(["push"]);
		expect(test.triggering?.branch_patterns?.map((b) => b.pattern)).toEqual([
			"lane/phone*",
		]);
		// Only a push that changes the app or this file runs it (lane/phone-srv pushes run nothing).
		expect(test.when?.changeset?.includes).toEqual([
			"native/ios/**",
			"codemagic.yaml",
		]);
		const testScript = scriptText(test);
		expect(testScript).toContain("cd native/ios");
		expect(testScript).toContain("naming.env");
		expect(testScript).toContain("xcodegen generate");
		// One simulator, named by the UDID `simctl create` prints, for the boot, the wait and the run.
		expect(testScript).toMatch(/UDID=\$\(xcrun simctl create /);
		expect(testScript).toContain('xcrun simctl boot "$UDID"');
		expect(testScript).toContain('xcrun simctl bootstatus "$UDID" -b');
		expect(testScript).toContain(
			'xcodebuild test -scheme Nick -destination "id=$SIM_UDID"',
		);
		expect(testScript).not.toContain("name=iPhone 16");
		// The logs it writes are the artifacts it keeps.
		expect(testScript).toContain("-resultBundlePath");
		expect(testScript).toContain("build/logs/xcodebuild-test.log");
		expect(testScript).toContain("build/logs/Nick.xcresult.zip");
		expect(test.artifacts).toEqual(["build/logs/*.log", "build/logs/*.zip"]);
		expect(testScript).toContain("CODE_SIGNING_ALLOWED=NO");
		// Unsigned: no signing step, no integration, no publishing.
		expect(test.integrations).toBeUndefined();
		expect(test.publishing).toBeUndefined();
		expect(testScript).not.toMatch(
			/fetch-signing-files|keychain|use-profiles|build-ipa/,
		);

		const flight = w["ios-testflight"] as Workflow;
		expect(flight.triggering).toBeUndefined(); // manual only
		expect(typeof flight.integrations?.app_store_connect).toBe("string");

		// iOS review 2 n2: both workflows run one pinned XcodeGen, a release download checked against its
		// SHA-256 before it runs, never whatever `brew install xcodegen` gives that day.
		for (const name of ["ios-test", "ios-testflight"]) {
			const s = scriptText(w[name] as Workflow);
			expect(s, name).not.toMatch(/brew install xcodegen/);
			expect(s, name).toContain("XCODEGEN_VERSION=2.46.0");
			expect(s, name).toContain(
				"XCODEGEN_SHA256=4d9e34b62172d645eed6457cac13fc222569974098ef4ee9c3368bedf0196806",
			);
			expect(s, name).toContain(
				"https://github.com/yonaskolb/XcodeGen/releases/download/$XCODEGEN_VERSION/xcodegen.zip",
			);
			expect(s, name).toMatch(/shasum -a 256 -c/);
			expect(s.indexOf("shasum -a 256 -c"), name).toBeLessThan(
				s.indexOf("xcodegen generate"),
			);
			expect(s, name).toContain("xcodegen generate");
		}

		// Nothing identifying or secret: no keys, no numeric app id, no Apple team id.
		const text = read(CODEMAGIC);
		expect(text).not.toMatch(/-----BEGIN/);
		expect(text).not.toMatch(/\b\d{9,}\b/);
		// An Apple team id: ten capitals and digits, both present.
		expect(text).not.toMatch(
			/\b(?=[0-9A-Z]*[0-9])(?=[0-9A-Z]*[A-Z])[0-9A-Z]{10}\b/,
		);
		// The bundle id comes from naming.env, never written here.
		expect(text).not.toContain("com.example");
		expect(text).not.toMatch(
			/(api[_-]?key|password|secret|token|private[_-]?key|team[_-]?id)\s*[:=]\s*\S/i,
		);
	});

	// gitleaks runs over the whole history in CI's secrets job (`pnpm secrets`); here it scans just
	// this file when the binary is present, so a local run shows the file is clean.
	const gitleaks = spawnSync("gitleaks", ["version"]).status === 0;
	it.runIf(gitleaks)("gitleaks finds nothing in codemagic.yaml", () => {
		expect(existsSync(CODEMAGIC)).toBe(true);
		const run = spawnSync(
			"gitleaks",
			[
				"detect",
				"--no-git",
				"--no-banner",
				"--redact",
				"--source",
				CODEMAGIC,
				"--config",
				join(ROOT, ".gitleaks.toml"),
			],
			{ encoding: "utf8" },
		);
		expect(run.status, run.stdout + run.stderr).toBe(0);
	});
});
