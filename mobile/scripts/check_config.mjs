// `npm run config:check`: what `expo config --type public` resolves, for each build variant, with
// the network off (EXPO_OFFLINE=1). It fails when the config does not load, or when a store build
// would lack an identifier, a version or a build number, or would ask for a permission the app
// never uses (D-159), or would block the microphone that hold-to-talk needs (D-158, D-163).
// Prints one line per variant; nothing secret is in the public config.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const cli = join(dirname(require.resolve("expo/package.json")), "bin", "cli");
const ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;
const MUST_BLOCK = ["android.permission.READ_EXTERNAL_STORAGE", "android.permission.SYSTEM_ALERT_WINDOW"];
// Hold-to-talk (D-158) records only while the owner holds the mic button: the microphone must not be blocked (D-163).
const MUST_ALLOW = ["android.permission.RECORD_AUDIO"];

let failed = false;
for (const variant of ["development", "preview", "production"]) {
	const problems = [];
	let c;
	try {
		const out = execFileSync(process.execPath, [cli, "config", "--type", "public", "--json"], {
			cwd: root,
			env: { ...process.env, EXPO_OFFLINE: "1", APP_VARIANT: variant, EXPO_NO_TELEMETRY: "1" },
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
		c = JSON.parse(out);
	} catch {
		problems.push("expo config did not load");
	}
	if (c) {
		if (!ID.test(c.ios?.bundleIdentifier ?? "")) problems.push("ios.bundleIdentifier");
		if (!ID.test(c.android?.package ?? "")) problems.push("android.package");
		if (!/^\d+\.\d+\.\d+$/.test(c.version ?? "")) problems.push("version");
		if (!/^\d+$/.test(c.ios?.buildNumber ?? "")) problems.push("ios.buildNumber");
		if (!Number.isInteger(c.android?.versionCode) || c.android.versionCode < 1) problems.push("android.versionCode");
		if (c.android?.allowBackup !== false) problems.push("android.allowBackup");
		for (const p of MUST_BLOCK) if (!(c.android?.blockedPermissions ?? []).includes(p)) problems.push(`not blocked: ${p}`);
		for (const p of c.android?.permissions ?? []) if (MUST_BLOCK.includes(p)) problems.push(`asks for ${p}`);
		for (const p of MUST_ALLOW) if ((c.android?.blockedPermissions ?? []).includes(p)) problems.push(`blocked: ${p}`);
		if (c.extra?.variant !== variant) problems.push("extra.variant");
	}
	if (problems.length > 0) failed = true;
	process.stdout.write(
		problems.length > 0
			? `config ${variant}: FAILED (${problems.join(", ")})\n`
			: `config ${variant}: ok (${c.ios.bundleIdentifier}, ${c.android.package}, ${c.version} build ${c.ios.buildNumber}/${c.android.versionCode})\n`,
	);
}
process.exitCode = failed ? 1 : 0;
