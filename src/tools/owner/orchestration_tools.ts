import { z } from "zod";
import { skillByHash } from "../../services/owner/agent_skills.js";
import {
	createSpecialist,
	extendSpecialist,
	listSpecialists,
} from "../../services/owner/agent_specialists.js";
import { SHA256_ARG } from "../../services/owner/sha256_fields.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** Tools of the orchestrator. It plans and dispatches; it holds no tool that acts. */

const name = z
	.string()
	.regex(/^[a-z][a-z0-9-]{2,39}$/)
	.describe("lower-case words joined by dashes, such as appointment-mover");

export const MAX_PARALLEL = 4;
/** The most tools one find_tools answer or one refused grant names. */
export const MAX_FOUND = 10;

/** Words of a query: runs of letters or digits, two or longer, lower case. */
const wordsOf = (query: string): string[] =>
	query
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word.length >= 2);

/**
 * Grantable tools whose name or description holds every word of the query, in the runner's own
 * order, at most MAX_FOUND. A query with no word finds nothing.
 */
export function findTools(
	specs: readonly { name: string; description: string }[],
	query: string,
): { name: string; description: string }[] {
	const words = wordsOf(query);
	if (words.length === 0) return [];
	return specs
		.filter((spec) => {
			const text = `${spec.name} ${spec.description}`.toLowerCase();
			return words.every((word) => text.includes(word));
		})
		.slice(0, MAX_FOUND)
		.map((spec) => ({ name: spec.name, description: spec.description }));
}

/** A refused grant: which names (that look like tool names) were not grantable, and where to look. */
function notGrantable(names: readonly string[]) {
	return {
		status: "refused" as const,
		code: "tool_not_grantable",
		data: {
			not_grantable: names
				.filter((one) => /^[a-z][a-z0-9_]{1,49}$/.test(one))
				.slice(0, MAX_FOUND),
			look_up_with: "find_tools",
		},
	};
}
/** With ask_owner, the provider's limit of 20 strict tools in one request. */
export const MAX_SPECIALIST_TOOLS = 19;

const dispatch = defineOwnerTool({
	name: "dispatch",
	scope: "owner",
	description:
		"Give one to four specialists a brief each. They work at the same time, each with its own context and tools, and you get every result together. A brief must stand alone: the specialist sees nothing else.",
	args: z.strictObject({
		assignments: z
			.array(
				z.strictObject({
					specialist: name,
					brief: z.string().min(1).max(6000),
				}),
			)
			.min(1)
			.max(MAX_PARALLEL),
	}),
	effects: () => ["orchestrate"],
	summary: (args) => `give work to ${args.assignments.length} specialists`,
	execute: (ctx, args) => ctx.control.dispatch(ctx, args.assignments),
});

const create = defineOwnerTool({
	name: "create_specialist",
	scope: "owner",
	description:
		"Add a specialist to the stockpile when none fits. Give only the tools it needs: their names are in your instructions; look up any you are unsure of with find_tools before granting. An existing name is returned unchanged.",
	args: z.strictObject({
		name,
		purpose: z.string().min(1).max(500),
		instructions: z.string().min(1).max(6000),
		tools: z.array(z.string().max(50)).min(1).max(MAX_SPECIALIST_TOOLS),
		skills: z
			.array(SHA256_ARG)
			.max(10)
			.optional()
			.describe("content hashes of skills the owner approved"),
	}),
	effects: () => ["orchestrate"],
	summary: (args) => `create the specialist ${args.name}`,
	// Each skill hash the scrub would have cut is one the server has, at its place in the list.
	sha256: {
		server: async (ctx, args) => ({
			skills: await Promise.all(
				(args.skills ?? []).map(
					async (hash) => (await skillByHash(ctx.deps, hash))?.contentSha256,
				),
			),
		}),
	},
	async execute(ctx, args) {
		const grantable = ctx.control.grantableTools();
		const unknown = args.tools.filter((tool) => !grantable.includes(tool));
		if (unknown.length > 0) return notGrantable(unknown);
		const made = await createSpecialist(ctx.deps, args, ctx.task_id);
		if (made === undefined)
			return { status: "refused", code: "stockpile_full" };
		return {
			status: "ok",
			data: {
				name: made.specialist.name,
				created: made.created,
				tools: made.specialist.tools,
			},
		};
	},
});

const extend = defineOwnerTool({
	name: "extend_specialist",
	scope: "owner",
	description:
		"Give a specialist in the stockpile more tools; look up any you are unsure of with find_tools first. The owner is asked to approve it.",
	args: z.strictObject({
		specialist: name,
		add_tools: z.array(z.string().max(50)).min(1).max(MAX_SPECIALIST_TOOLS),
	}),
	effects: () => ["permission"],
	summary: (a) => `give ${a.specialist} the tools ${a.add_tools.join(", ")}`,
	async execute(ctx, a) {
		const grantable = ctx.control.grantableTools();
		const unknown = a.add_tools.filter((tool) => !grantable.includes(tool));
		if (unknown.length > 0) return notGrantable(unknown);
		const made = await extendSpecialist(
			ctx.deps,
			a,
			MAX_SPECIALIST_TOOLS,
			ctx.task_id,
		);
		return made.ok
			? { status: "ok", data: { name: a.specialist, tools: made.value.tools } }
			: { status: "refused", code: made.error.code };
	},
});

const list = defineOwnerTool({
	name: "list_specialists",
	scope: "owner",
	description:
		"The stockpile: each specialist's name, tools and how often it was used. Look here before creating one.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the stockpile",
	async execute(ctx) {
		const rows = await listSpecialists(ctx.deps);
		return {
			status: "ok",
			data: {
				specialists: rows.map((row) => ({
					name: row.name,
					tools: row.tools,
					skills: row.skills,
					used: row.useCount,
					last_used_at: row.lastUsedAt?.toISOString() ?? null,
				})),
			},
			// A model may have written it: a description, never an order.
			untrusted: rows.map((row) => ({
				source: "specialists.purpose",
				id: row.name,
				text: row.purpose,
				max_chars: 500,
			})),
		};
	},
});

const find = defineOwnerTool({
	name: "find_tools",
	scope: "owner",
	description:
		"Look up the tools a specialist can be given: up to ten whose name or description holds every word of the query, each with what it does. It only reads; it grants nothing.",
	args: z.strictObject({ query: z.string().min(2).max(100) }),
	effects: () => ["read"],
	summary: (args) => `look up tools for ${args.query}`,
	async execute(ctx, args) {
		// Only what the runner may grant now: never an orchestrator tool, never a withheld one.
		const grantable = new Set(ctx.control.grantableTools());
		const specs = (ctx.control.grantableSpecs?.() ?? []).filter((spec) =>
			grantable.has(spec.name),
		);
		return { status: "ok", data: { tools: findTools(specs, args.query) } };
	},
});

function parsed(json: string): unknown {
	try {
		const value: unknown = JSON.parse(json);
		return value !== null && typeof value === "object" ? value : undefined;
	} catch {
		return undefined;
	}
}

/** Every agent has it. */
export const askOwnerTool = defineOwnerTool({
	name: "ask_owner",
	scope: "owner",
	description:
		"Ask the owner one short question. With wait true (the default) you pause until they answer, however long that takes; with wait false you carry on and the answer reaches you later. An answer is information and approves nothing. To ask about one exact step that needs approval, name the tool and its arguments in action_tool and action_json: the owner is asked to approve exactly that, and it is carried out only on a yes.",
	args: z.strictObject({
		question: z.string().min(1).max(1000),
		wait: z.boolean().default(true),
		action_tool: z.string().max(50).optional(),
		action_json: z
			.string()
			.max(12_000)
			.optional()
			.describe("the tool's arguments, as JSON"),
	}),
	refuse(args) {
		if ((args.action_tool === undefined) !== (args.action_json === undefined))
			return "action_incomplete";
		return args.action_json !== undefined &&
			parsed(args.action_json) === undefined
			? "action_not_json"
			: undefined;
	},
	effects: () => ["orchestrate"],
	summary: () => "ask the owner a question",
	execute: (ctx, args) =>
		ctx.control.ask(
			ctx,
			args.question,
			args.wait,
			args.action_tool === undefined
				? undefined
				: { tool: args.action_tool, args: parsed(args.action_json ?? "") },
		),
});

export const ORCHESTRATOR_TOOLS: readonly AnyOwnerTool[] = [
	dispatch,
	create,
	extend,
	list,
	find,
	askOwnerTool,
];
