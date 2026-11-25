import { z } from "zod";
import { moneyView } from "../../services/office/money.js";
import { found, outside } from "./office_common.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** What is owed and what is out, for the owner's agents: numbers code added up. */

const money = defineOwnerTool({
	name: "money_view",
	scope: "owner",
	description:
		"Who owes what by age, estimates out, agreed change orders not invoiced, and this month's invoiced and received. Minor units, one section per currency; never add two currencies up.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "read who owes what",
	async execute(ctx) {
		const view = await moneyView(ctx.deps);
		return found(
			{
				month: view.month,
				fictional_rows: view.has_seeded,
				currencies: view.currencies.map((c) => ({
					...c,
					debtors: c.debtors.slice(0, 30).map(({ contact_name, ...d }) => d),
					debtors_total: c.debtors.length,
					unbilled: c.unbilled.slice(0, 30).map(({ contact_name, ...u }) => u),
				})),
			},
			view.currencies.flatMap((c) =>
				c.debtors
					.slice(0, 30)
					.map((d) =>
						outside("contacts.record", d.contact_id, { name: d.contact_name }),
					),
			),
		);
	},
});

export const MONEY_TOOLS: readonly AnyOwnerTool[] = [money];
