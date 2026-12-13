import type { ConfigContext, ExpoConfig } from "expo/config";

/*
 * The app's production configuration (D-159, lane prodready). app.json keeps the shared base
 * (name, icons, plugins and their permission sentences); this file adds what a store build needs
 * and what changes per build variant. Checked offline by `npm run config:check` (CI) and by
 * src/__tests__/app_config.test.ts.
 *
 * FOR BOBBY TO CHANGE before the first store build (docs/runbooks/phone_production.md):
 * - the identifiers in app.json, `ios.bundleIdentifier` and `android.package`: `app.gandalf.owner`
 *   is a placeholder, and an identifier cannot be changed once an app is published under it;
 * - BUILD below: `version` is what people see; the build numbers go up by one for every upload.
 */

/** The build numbers of the next upload. Each store refuses one it has seen before. */
export const BUILD = {
	ios_build_number: "1",
	android_version_code: 1,
} as const;

export type Variant = "development" | "preview" | "production";

const VARIANTS: Record<Variant, { suffix: string; name_suffix: string }> = {
	development: { suffix: ".dev", name_suffix: " (dev)" },
	preview: { suffix: ".preview", name_suffix: " (preview)" },
	production: { suffix: "", name_suffix: "" },
};

/**
 * Android permissions the libraries would add that this app never uses. The camera (pairing QR,
 * stock photos) and biometrics (Face ID before approving) and vibration (haptics after an approval) are kept. A picked photo comes through
 * the system photo picker, which needs no storage permission. The microphone is kept for hold-to-talk
 * (D-158): it records only while the owner holds the mic button.
 */
export const BLOCKED_ANDROID_PERMISSIONS = [
	"android.permission.READ_EXTERNAL_STORAGE",
	"android.permission.WRITE_EXTERNAL_STORAGE",
	"android.permission.READ_MEDIA_IMAGES",
	"android.permission.READ_MEDIA_VIDEO",
	"android.permission.READ_MEDIA_AUDIO",
	"android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
	"android.permission.ACCESS_MEDIA_LOCATION",
	"android.permission.SYSTEM_ALERT_WINDOW",
] as const;

/** The variant from APP_VARIANT (eas.json sets it per profile); unset means production. */
export function variantOf(value: string | undefined): Variant {
	if (value === undefined || value === "") return "production";
	if (value === "development" || value === "preview" || value === "production") return value;
	throw new Error("APP_VARIANT must be development, preview or production");
}

export function withProduction(config: ExpoConfig, variant: Variant): ExpoConfig {
	const v = VARIANTS[variant];
	const ios = config.ios ?? {};
	const android = config.android ?? {};
	if (!ios.bundleIdentifier || !android.package)
		throw new Error("app.json must name ios.bundleIdentifier and android.package");
	return {
		...config,
		name: `${config.name}${v.name_suffix}`,
		ios: {
			...ios,
			bundleIdentifier: `${ios.bundleIdentifier}${v.suffix}`,
			buildNumber: BUILD.ios_build_number,
		},
		android: {
			...android,
			package: `${android.package}${v.suffix}`,
			versionCode: BUILD.android_version_code,
			// The paired phone's data (its address; the token is in the keystore) is never copied
			// to a cloud backup or another phone: a restored phone pairs again.
			allowBackup: false,
			blockedPermissions: [...BLOCKED_ANDROID_PERMISSIONS],
		},
		extra: { ...config.extra, variant },
	};
}

export default ({ config }: ConfigContext): ExpoConfig =>
	withProduction(config as ExpoConfig, variantOf(process.env.APP_VARIANT));
