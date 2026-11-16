import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
	type BusinessConfig,
	parseBusinessConfig,
} from "../config/business.js";
import { type Fixture, fixtureSchema } from "../simulator/fixture_schema.js";

/**
 * The FICTIONAL demo business the harness runs against (evals/demo_business/). It is kept out
 * of config/business/ (the real client's facts) and validated by the same business schema.
 */
export const DEMO_BUSINESS_DIR = fileURLToPath(
	new URL("../../evals/demo_business/", import.meta.url),
);

export interface DemoBusiness {
	/** The document as written; handed to each run's fixture setup. */
	raw: Record<string, unknown>;
	config: BusinessConfig;
	products: Fixture["setup"]["products"];
}

export function loadDemoBusiness(
	dir: string = DEMO_BUSINESS_DIR,
): DemoBusiness {
	const raw = parseYaml(
		readFileSync(join(dir, "business.yaml"), "utf8"),
	) as Record<string, unknown> | null;
	if (raw === null || typeof raw !== "object")
		throw new Error(`${dir}business.yaml is empty`);
	const config = parseBusinessConfig(raw);
	if (!/FICTIONAL/.test(config.business.name ?? ""))
		throw new Error(
			"the demo business must be marked FICTIONAL in business.name",
		);
	const products = fixtureSchema.shape.setup.parse({
		products: parseYaml(readFileSync(join(dir, "products.yaml"), "utf8")),
	}).products;
	return { raw, config, products };
}
