import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsPhotoStore } from "../../../src/adapters/photo_store/fs.js";
import type { ResaleDeps } from "../../../src/services/resale/common.js";
import { proposeItem } from "../../../src/services/resale/intake.js";
import { confirmItem } from "../../../src/services/resale/stock.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";

export const RESALE_CONFIG = {
	...SCHEDULING_CONFIG,
	business: { name: "Testwork Example" },
	resale: {
		listing_channels: {
			marketplace: { label: "Marketplace", title_max: 60, body_max: 400 },
			classifieds: { label: "Classifieds", title_max: 40, body_max: 200 },
		},
	},
	pricing: { tax: { mode: "added", rate_bps: 1300 } },
};

export interface ResaleWorld {
	readonly deps: TestDeps & ResaleDeps;
	readonly dir: string;
	close(): Promise<void>;
}

export async function createResaleWorld(
	config: unknown = RESALE_CONFIG,
): Promise<ResaleWorld> {
	const base = await createTestDeps(config);
	const dir = mkdtempSync(join(tmpdir(), "resale-"));
	const deps = Object.assign(base, { photos: new FsPhotoStore(dir) });
	return {
		deps,
		dir,
		async close() {
			await base.close();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

export function must<T, E>(
	result: { ok: true; value: T } | { ok: false; error: E },
): T {
	if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.error)}`);
	return result.value;
}

export const CHAIR = {
	sku: null,
	title: "Oak chair",
	category: "furniture",
	condition: "One scratch on the seat",
	measurements: "45 cm wide, 90 cm high",
	quantity: 1,
	location: "Bay 2",
	unit_cost_minor: 4321,
	list_price_minor: 12000,
	currency: "CAD",
	provenance: "Estate sale",
};

export async function stocked(
	w: ResaleWorld,
	over: Partial<typeof CHAIR & { sku: string | null }> = {},
): Promise<{ item_id: string; sku: string; product_id: string }> {
	const { item_id } = must(
		await proposeItem(w.deps, { owner_words: "a chair" }),
	);
	return must(await confirmItem(w.deps, { item_id, ...CHAIR, ...over }));
}
