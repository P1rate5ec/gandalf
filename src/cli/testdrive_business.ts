import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
	type BusinessConfig,
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../config/business.js";

/**
 * The FICTIONAL business of `pnpm testdrive` (testdrive/): kept out of config/business/ (the real
 * client's facts) and refused unless it says it is fictional.
 */
const FILE = fileURLToPath(
	new URL("../../testdrive/business.yaml", import.meta.url),
);
const PRODUCTS = fileURLToPath(
	new URL("../../testdrive/products.yaml", import.meta.url),
);

/** The copy the owner's assistant may change, under var; a new one starts from the fiction. */
export function testdriveCopy(
	path: string = fileURLToPath(
		new URL("../../var/testdrive/business.yaml", import.meta.url),
	),
): string {
	if (!existsSync(path)) {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		copyFileSync(FILE, path);
	}
	return path;
}

/** The test drive's own copy (TESTDRIVE_BUSINESS_FILE), else the fiction as shipped. */
export function loadTestdriveBusiness(
	path: string = process.env.TESTDRIVE_BUSINESS_FILE || FILE,
): BusinessConfig {
	const config = parseBusinessConfig(withTestLimits(read(path)));
	if (!/FICTIONAL/.test(config.business.name ?? ""))
		throw new Error(
			"the test drive's business must be marked FICTIONAL in business.name",
		);
	return config;
}

const read = (path: string): unknown => parseYaml(readFileSync(path, "utf8"));

/** A copy made before the site's limits were settings gets the test drive's raised ones. */
function withTestLimits(own: unknown): unknown {
	const site = (own as { website?: Record<string, unknown> } | null)?.website;
	if (site === undefined || "limits" in site) return own;
	const shipped = read(FILE) as { website: { limits: unknown } };
	return {
		...(own as object),
		website: { ...site, limits: shipped.website.limits },
	};
}

/** The raw catalogue; the brain's command validates it against the fixture schema. */
export function loadTestdriveProducts(): unknown {
	return parseYaml(readFileSync(PRODUCTS, "utf8"));
}

/** The fictional owner policy, so price talk can be tried; validated where it is used. */
export function loadTestdriveNegotiation(): unknown {
	return parseYaml(
		readFileSync(
			fileURLToPath(
				new URL("../../testdrive/negotiation.yaml", import.meta.url),
			),
			"utf8",
		),
	);
}

/** Why a test-drive process must not start here, or undefined. Names only, never values. */
export function testdriveRefusal(
	env: Readonly<Record<string, string | undefined>>,
): string | undefined {
	if (env.NODE_ENV === "production")
		return "refusing to start with NODE_ENV=production: the test drive is a developer's tool.";
	if (env.TESTDRIVE !== "1")
		return "start it with `pnpm testdrive`, which sets up its own database and settings.";
	// The test drive writes to its own database only, on this machine's throwaway cluster.
	if (
		!/^postgres:\/\/[^/@]+@127\.0\.0\.1:\d+\/gandalf_testdrive$/.test(
			env.DATABASE_URL ?? "",
		)
	)
		return "DATABASE_URL is not the test drive's own database.";
	return undefined;
}

/** The test drive's business in a test drive, else the real one; a message when neither may be. */
export function businessFor(
	env: Readonly<Record<string, string | undefined>>,
): BusinessConfig | string {
	if (env.TESTDRIVE !== "1")
		return loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH);
	return testdriveRefusal(env) ?? loadTestdriveBusiness();
}
