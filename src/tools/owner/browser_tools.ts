import { z } from "zod";
import { type ActGuard, ComputerError } from "../../adapters/computer/port.js";
import { isSecretPath } from "../../domain/owner_agent/paths.js";
import { checkWebUrl } from "../../domain/owner_agent/web_url.js";
import { digitNormalForm } from "../../domain/safety/digit_normal_form.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
	type OwnerToolResult,
} from "./types.js";

/**
 * The computer port: a simulated desktop, a browser with a fresh profile, or the owner's own
 * Mac. Looking is free. Acts wait for the owner: one yes for the task covers the plain ones, and
 * what sends, spends, deletes, permits or cannot be told is asked exactly (registry.ts). The
 * kill switch stops it all.
 */

const CARD_DIGITS = /(?:\d[\s-]*){13,19}/;
const blocked = (ctx: OwnerToolContext): OwnerToolResult | undefined =>
	ctx.computer === undefined
		? { status: "refused", code: "not_available" }
		: ctx.computerKilled?.() === true
			? { status: "refused", code: "killed" }
			: undefined;

const guardOf = (ctx: OwnerToolContext): ActGuard =>
	ctx.actGuard ??
	(() => (ctx.computerKilled?.() === true ? "killed" : undefined));

/** A refusal in plain words, so that the agent can tell the owner what to do. */
const plainly = async (
	step: () => Promise<OwnerToolResult>,
): Promise<OwnerToolResult> => {
	try {
		return await step();
	} catch (error) {
		if (!(error instanceof ComputerError)) throw error;
		return {
			status: "refused",
			code: error.code,
			...(error.help === "" ? {} : { data: { tell_the_owner: error.help } }),
		};
	}
};

const look = (ctx: OwnerToolContext): Promise<OwnerToolResult> =>
	plainly(() => lookNow(ctx));

const lookNow = async (ctx: OwnerToolContext): Promise<OwnerToolResult> => {
	const no = blocked(ctx);
	if (no !== undefined || ctx.computer === undefined)
		return no ?? { status: "refused", code: "not_available" };
	const view = await ctx.computer.read(ctx.signal);
	return {
		status: "ok",
		data: { driver: ctx.computer.kind, screen: view.screen ?? "none" },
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
		"Open a public web page. Needs the owner's yes to control the computer.",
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
		return plainly(async () => {
			await ctx.computer?.open(a.url, ctx.signal, guardOf(ctx));
			return look(ctx);
		});
	},
});

const read = defineOwnerTool({
	name: "screen_read",
	scope: "owner",
	description:
		"What the computer or browser shows, as numbered text lines (role, label, value, centre x,y), and the id of this screen.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the screen",
	execute: look,
});

const act = defineOwnerTool({
	name: "computer_act",
	scope: "owner",
	description:
		"One click, mouse_move, scroll, key or typed text, or open an app or file. Needs the owner's yes for the task; risky or unclear acts are asked exactly. Read the screen first.",
	args: z.strictObject({
		name: z.enum([
			"click",
			"mouse_move",
			"scroll",
			"type",
			"key",
			"open_app",
			"open_file",
		]),
		screen: z.string().max(64).describe("the screen id from screen_read"),
		element: z
			.string()
			.max(200)
			.optional()
			.describe('what is at x,y, as the screen shows it: AXButton "Send"'),
		x: z.number().int().min(-10_000).max(10_000).optional(),
		y: z.number().int().min(-10_000).max(10_000).optional(),
		amount: z
			.number()
			.int()
			.min(-50)
			.max(50)
			.optional()
			.describe("lines to scroll; negative is down"),
		text: z.string().max(4000).optional(),
		target: z
			.string()
			.max(200)
			.optional()
			.describe("the app, the file's full path, or the key, such as cmd+s"),
	}),
	effects: () => ["computer_input"],
	summary: (a) => `use the computer (${a.name.replaceAll("_", " ")})`,
	refuse(a) {
		// D-137: digits are counted in the digit normal form; one that cannot be made is refused.
		const typed = digitNormalForm(
			`${a.text ?? ""} ${a.target ?? ""} ${a.element ?? ""}`,
		);
		if (!typed.ok || CARD_DIGITS.test(typed.text)) return "card_digits";
		return a.name === "open_file" && isSecretPath(a.target ?? "")
			? "secret_path"
			: undefined;
	},
	async execute(ctx, a) {
		const no = blocked(ctx);
		if (no !== undefined || ctx.computer === undefined)
			return no ?? { status: "refused", code: "not_available" };
		const { computer } = ctx;
		return plainly(async () => {
			const said = await computer.act(
				{
					name: a.name,
					screen: a.screen,
					...(a.element === undefined ? {} : { element: a.element }),
					...(a.amount === undefined ? {} : { amount: a.amount }),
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
				guardOf(ctx),
			);
			return {
				status: "ok",
				data: { driver: computer.kind },
				untrusted: [{ source: "screen", id: "result", text: said }],
			};
		});
	},
});

export const BROWSER_TOOLS: readonly AnyOwnerTool[] = [open, read, act];
