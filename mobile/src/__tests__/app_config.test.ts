// The store build's configuration (D-159): identifiers, build numbers, permissions and the EAS
// profiles, checked without the network. `npm run config:check` checks what `expo config` prints.

import type { ExpoConfig } from "expo/config";
import config, { BLOCKED_ANDROID_PERMISSIONS, BUILD, variantOf, withProduction } from "../../app.config";
import appJson from "../../app.json";
import eas from "../../eas.json";

const base = appJson.expo as unknown as ExpoConfig;
const ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;

describe("app.config", () => {
	it("production keeps the identifiers of app.json and adds the build numbers", () => {
		const c = withProduction(base, "production");
		expect(c.name).toBe("Gandalf");
		expect(c.ios?.bundleIdentifier).toBe(base.ios?.bundleIdentifier);
		expect(c.android?.package).toBe(base.android?.package);
		expect(c.ios?.bundleIdentifier).toMatch(ID);
		expect(c.android?.package).toMatch(ID);
		expect(c.version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(c.ios?.buildNumber).toBe(BUILD.ios_build_number);
		expect(c.ios?.buildNumber).toMatch(/^\d+$/);
		expect(Number.isInteger(c.android?.versionCode)).toBe(true);
		expect(c.android?.allowBackup).toBe(false);
	});

	it("development and preview builds install beside production, under their own names", () => {
		const dev = withProduction(base, "development");
		const preview = withProduction(base, "preview");
		expect(dev.ios?.bundleIdentifier).toBe(`${base.ios?.bundleIdentifier}.dev`);
		expect(dev.android?.package).toBe(`${base.android?.package}.dev`);
		expect(preview.android?.package).toBe(`${base.android?.package}.preview`);
		expect(dev.name).toBe("Gandalf (dev)");
		for (const c of [dev, preview]) expect(c.android?.package).toMatch(ID);
	});

	it("an unknown variant refuses; unset is production", () => {
		expect(variantOf(undefined)).toBe("production");
		expect(variantOf("")).toBe("production");
		expect(() => variantOf("prod")).toThrow(/APP_VARIANT/);
	});

	it("permissions are the few the app uses: microphone only for hold-to-talk, no storage, no overlay", () => {
		const c = config({ config: base, projectRoot: ".", staticConfigPath: null, packageJsonPath: null } as never);
		const blocked = c.android?.blockedPermissions ?? [];
		for (const p of ["android.permission.READ_EXTERNAL_STORAGE", "android.permission.SYSTEM_ALERT_WINDOW"]) expect(blocked).toContain(p);
		expect(blocked).not.toContain("android.permission.RECORD_AUDIO");
		expect(blocked).not.toContain("android.permission.CAMERA");
		expect(blocked).not.toContain("android.permission.USE_BIOMETRIC");
		expect(blocked).not.toContain("android.permission.VIBRATE");
		expect([...BLOCKED_ANDROID_PERMISSIONS].sort()).toEqual([...new Set(blocked)].sort());
		// Every plugin that asks for the microphone gives the same hold-to-talk reason (D-158).
		const plugins = JSON.stringify(base.plugins);
		expect(plugins).not.toContain('"microphonePermission":false');
		const mics = plugins.match(/"microphonePermission":"([^"]+)"/g) ?? [];
		expect(mics.length).toBeGreaterThan(0);
		for (const m of mics) expect(m).toContain("only while you hold the mic button");
		// Every permission sentence says why, in plain words, naming the app.
		for (const sentence of plugins.match(/"(?:camera|photos|faceID|microphone)Permission":"([^"]+)"/g) ?? []) expect(sentence).toContain("Gandalf");
	});
});

describe("eas.json", () => {
	it("has the three profiles, each naming its variant, and no account, secret or submit detail", () => {
		expect(Object.keys(eas.build).sort()).toEqual(["development", "preview", "production"]);
		for (const [name, profile] of Object.entries(eas.build)) expect((profile as { env: { APP_VARIANT: string } }).env.APP_VARIANT).toBe(name);
		expect(eas.build.production.distribution).toBe("store");
		expect(eas.submit.production).toEqual({});
		const text = JSON.stringify(eas);
		for (const never of ["appleId", "ascAppId", "appleTeamId", "serviceAccountKeyPath", "password", "token", "secret", "owner", "projectId"])
			expect(text).not.toContain(never);
	});
});
