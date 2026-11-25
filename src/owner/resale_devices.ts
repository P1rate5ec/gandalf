import { resolve } from "node:path";
import { FsPhotoStore } from "../adapters/photo_store/fs.js";
import type { PhotoStore } from "../adapters/photo_store/port.js";
import { AnthropicStockDescriber } from "../adapters/stock_describer/anthropic.js";
import type { StockDescriber } from "../adapters/stock_describer/port.js";
import type { DriverState } from "../domain/owner_agent/surface.js";

/**
 * The resale desk's folder and, when its switch is on, who describes photos.
 *   RESALE_DIR                   photos, inbox and exports (default var/resale)
 *   OWNER_STOCK_DESCRIBER        "anthropic" sends photos to be described, each time with the
 *                                owner's yes; needs ANTHROPIC_API_KEY; unset is off
 *   OWNER_STOCK_DESCRIBER_MODEL  the model asked (default claude-sonnet-5-5)
 */
export interface ResaleDevices {
	readonly photos: PhotoStore;
	readonly describer?: StockDescriber;
}

const TIMEOUT_MS = 60_000;

export function resaleDevices(
	env: Readonly<Record<string, string | undefined>>,
	repo: string,
): { devices: ResaleDevices; state: DriverState } {
	const photos = new FsPhotoStore(
		resolve(repo, env.RESALE_DIR || "var/resale"),
	);
	const wanted = env.OWNER_STOCK_DESCRIBER === "anthropic";
	const apiKey = env.ANTHROPIC_API_KEY ?? "";
	const on = wanted && apiKey !== "";
	return {
		devices: on
			? {
					photos,
					describer: new AnthropicStockDescriber({
						apiKey,
						model: env.OWNER_STOCK_DESCRIBER_MODEL || "claude-sonnet-5-5",
						timeoutMs: TIMEOUT_MS,
					}),
				}
			: { photos },
		state: {
			name: "Photo descriptions",
			state: on ? "on" : "off",
			note: on
				? "one approval per item; the photos go to the model provider"
				: wanted
					? "ANTHROPIC_API_KEY is not set"
					: "set OWNER_STOCK_DESCRIBER=anthropic",
		},
	};
}
