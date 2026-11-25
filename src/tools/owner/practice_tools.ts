import { z } from "zod";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** Practice calls over the owner's current business file. Nothing is called and nobody is told. */

const practice = defineOwnerTool({
	name: "run_practice_calls",
	scope: "owner",
	description:
		"Run the practice calls against the business file as it is now and read the page of results. With the scripted caller and answerer it is free; real_model true uses the real model, needs max_usd (whole dollars), and the owner is asked to approve it. An empty only runs every call.",
	args: z.strictObject({
		only: z.array(z.string().regex(/^[a-z0-9-]{1,40}$/)).max(20),
		real_model: z.boolean(),
		max_usd: z.int().min(0).max(20),
	}),
	refuse: (a) =>
		a.real_model !== a.max_usd > 0 ? "real_model_and_max_usd" : undefined,
	effects: (a) => (a.real_model ? ["network", "spend"] : ["read"]),
	summary: (a) =>
		a.real_model
			? `run practice calls on the real model, at most ${a.max_usd} US dollars`
			: "run practice calls",
	async execute(ctx, a) {
		if (ctx.practice === undefined)
			return { status: "refused", code: "not_available" };
		if (a.real_model && ctx.practice.real_off !== undefined)
			return {
				status: "refused",
				code: "real_model_off",
				data: { message: ctx.practice.real_off },
			};
		const done = await ctx.practice.run(a, ctx.signal);
		return {
			status: done.ok ? "ok" : "error",
			...(done.code === undefined ? {} : { code: done.code }),
			data: {
				calls: done.calls,
				wrong: done.wrong,
				missing: done.missing,
				file: done.file,
			},
			untrusted: [
				{
					source: "practice.page",
					id: "latest",
					text: done.page,
					max_chars: 12_000,
				},
			],
		};
	},
});

export const PRACTICE_TOOLS: readonly AnyOwnerTool[] = [practice];
