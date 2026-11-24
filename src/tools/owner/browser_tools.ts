import { z } from "zod";
import { isSecretPath } from "../../domain/owner_agent/paths.js";
import { checkWebUrl } from "../../domain/owner_agent/web_url.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
	type OwnerToolResult,
} from "./types.js";

/**
 * The computer port: a simulated desktop, or a browser with a fresh profile. Looking is free;
 * opening a page and every click, key or typed text waits for the owner. The kill switch of
 * the computer-use desk stops it all.
 */

const CARD_DIGITS = /(?:\d[\s-]*){13,19}/;
const blocked = (ctx: OwnerToolContext): OwnerToolResult | undefined =>
	ctx.computer === undefined
		? { status: "refused", code: "not_available" }
		: ctx.computerKilled?.() === true
			? { status: "refused", code: "killed" }
			: undefined;

const look = async (ctx: OwnerToolContext): Promise<OwnerToolResult> => {
	const no = blocked(ctx);
	if (no !== undefined || ctx.computer === undefined)
		return no ?? { status: "refused", code: "not_available" };
	const view = await ctx.computer.read(ctx.signal);
	return {
		status: "ok",
		data: { driver: ctx.computer.kind },
		untrusted: [
			{
				source: "screen",
				id: view.url ?? "desktop",
				text: `${view.title}\n${view.text}`,
				max_chars: 20_000,
			},
		],
	};
};

const open = defineOwnerTool({
	name: "browser_open",
	scope: "owner",
	description:
		"Open a public web page. The owner is asked to approve the exact address.",
	args: z.strictObject({ url: z.string().max(2048) }),
	effects: () => ["network"],
	summary: () => "open a web page",
	refuse(a) {
		const checked = checkWebUrl(a.url);
		return checked.ok ? undefined : checked.code;
	},
	async execute(ctx, a) {
		const no = blocked(ctx);
		if (no !== undefined) return no;
		await ctx.computer?.open(a.url, ctx.signal);
		return look(ctx);
	},
});

const read = defineOwnerTool({
	name: "screen_read",
	scope: "owner",
	description: "What the browser or the simulated desktop shows, as text.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the screen",
	execute: look,
});

const act = defineOwnerTool({
	name: "computer_act",
	scope: "owner",
	description:
		"One click, key or typed text. The owner is asked to approve exactly that.",
	args: z.strictObject({
		name: z.enum(["click", "type", "key", "open_app", "open_file"]),
		x: z.number().int().min(0).max(10_000).optional(),
		y: z.number().int().min(0).max(10_000).optional(),
		text: z.string().max(4000).optional(),
		target: z.string().max(200).optional().describe("the app, file or key"),
	}),
	effects: () => ["computer_input"],
	summary: (a) => `use the computer (${a.name})`,
	refuse(a) {
		if (CARD_DIGITS.test(`${a.text ?? ""} ${a.target ?? ""}`))
			return "card_digits";
		return a.name === "open_file" && isSecretPath(a.target ?? "")
			? "secret_path"
			: undefined;
	},
	async execute(ctx, a) {
		const no = blocked(ctx);
		if (no !== undefined || ctx.computer === undefined)
			return no ?? { status: "refused", code: "not_available" };
		const said = await ctx.computer.act(
			{
				name: a.name,
				...(a.x === undefined ? {} : { x: a.x }),
				...(a.y === undefined ? {} : { y: a.y }),
				...(a.text === undefined ? {} : { text: a.text }),
				...(a.target === undefined
					? {}
					: a.name === "key"
						? { key: a.target }
						: a.name === "open_app"
							? { app: a.target }
							: { path: a.target }),
			},
			ctx.signal,
		);
		return {
			status: "ok",
			data: { driver: ctx.computer.kind },
			untrusted: [{ source: "screen", id: "result", text: said }],
		};
	},
});

export const BROWSER_TOOLS: readonly AnyOwnerTool[] = [open, read, act];
