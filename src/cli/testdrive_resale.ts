/**
 * The resale desk's rows of `pnpm testdrive`: FICTIONAL, marked seeded, written once into the
 * test drive's own database, then this process ends. Owner code, so the brain (a public
 * closure) does not run it. No photo, no model, nothing sent.
 */
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import type { ServiceDeps } from "../services/deps.js";
import { addBuyLead, draftLimits } from "../services/resale/buying.js";
import { recordInquiry } from "../services/resale/conversations.js";
import { proposeItem } from "../services/resale/intake.js";
import {
	confirmItem,
	listStock,
	markSeeded,
} from "../services/resale/stock.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
import {
	loadTestdriveBusiness,
	testdriveRefusal,
} from "./testdrive_business.js";

const MARK = "FICTIONAL test drive seed";

function must<T>(
	result: { ok: true; value: T } | { ok: false; error: { code: string } },
): T {
	if (!result.ok) throw new Error(`test drive seed: ${result.error.code}`);
	return result.value;
}

const ITEMS = [
	{
		sku: "BB-USED-WORKBENCH",
		title: "Used pine workbench",
		category: "tools",
		condition: "Scratches on the top",
		measurements: "150 cm wide, 85 cm high",
		quantity: 1,
		list_price_minor: 18000,
		unit_cost_minor: 7000,
	},
	{
		sku: "BB-SALVAGED-DOOR",
		title: "Salvaged oak door",
		category: "doors",
		condition: "Old varnish, one hinge missing",
		measurements: "80 cm wide, 200 cm high",
		quantity: 3,
		list_price_minor: 9500,
		unit_cost_minor: 3000,
	},
] as const;

/** Nothing when the desk already holds a row. */
export async function seedTestdriveResale(
	deps: ServiceDeps,
): Promise<{ seeded: boolean }> {
	if ((await listStock(deps, 1)).length > 0) return { seeded: false };
	for (const item of ITEMS) {
		const { item_id } = must(
			await proposeItem(deps, { owner_words: `${MARK}: ${item.title}` }),
		);
		must(
			await confirmItem(deps, {
				...item,
				item_id,
				currency: "CAD",
				location: "Yard, rack 2",
				provenance: MARK,
			}),
		);
		await markSeeded(deps, item_id);
	}
	const open = must(
		await proposeItem(deps, { owner_words: `${MARK}: a box of brass handles` }),
	);
	await markSeeded(deps, open.item_id);
	must(
		await recordInquiry(deps, {
			conversation_id: null,
			sku: ITEMS[1].sku,
			channel: "pasted",
			from: null,
			contact_id: null,
			text: `${MARK}: is the oak door still there?`,
			offer: null,
		}),
	);
	must(
		await addBuyLead(deps, {
			description: `${MARK}: six salvaged windows`,
			category: "windows",
			quantity: 6,
			asking_unit_minor: 4000,
			currency: "CAD",
			contact_id: null,
		}),
	);
	/* A draft: it judges nothing until the owner activates it. */
	must(
		await draftLimits(deps, {
			currency: "CAD",
			categories: {
				windows: {
					maximum_unit_minor: 3500,
					opening_bps: 7000,
					maximum_quantity: 10,
				},
			},
		}),
	);
	return { seeded: true };
}

async function main(): Promise<void> {
	const refusal = testdriveRefusal(process.env);
	if (refusal !== undefined) {
		process.stderr.write(`resale seed: ${refusal}\n`);
		process.exitCode = 1;
		return;
	}
	const handle = await openDatabase({
		...process.env,
		DATABASE_MIGRATE: "off",
	});
	try {
		const { seeded } = await seedTestdriveResale({
			db: handle.db,
			clock: new SystemClock(),
			ids: new RandomIdGenerator(),
			config: loadTestdriveBusiness(),
		});
		if (seeded) process.stdout.write("testdrive: resale desk (fictional)\n");
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) await runCli("resale seed", main);
