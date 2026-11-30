import { z } from "zod";
import type {
	SkillCatalogue,
	SkillGrant,
	SkillStore,
} from "../../adapters/skills/port.js";
import { scanSkill } from "../../domain/owner_agent/skill_scan.js";
import {
	admitSkill,
	listSkills,
	recordQuarantined,
	skillByHash,
} from "../../services/owner/agent_skills.js";
import { SHA256_ARG } from "../../services/owner/sha256_fields.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
	type OwnerToolResult,
} from "./types.js";

/**
 * Finding skills for specialists. Searching online needs one approval for the task (named hosts,
 * GET only, 20 requests, 30 minutes), kept in memory: a restart asks again. A found skill is
 * quarantined, and using it needs a second approval, of its exact hash.
 */

const REQUESTS = 20;
const MINUTES = 30;
const grants = new WeakMap<SkillStore, Map<string, SkillGrant>>();

function grantOf(
	ctx: OwnerToolContext,
	store: SkillStore,
): SkillGrant | undefined {
	const grant = grants.get(store)?.get(ctx.task_id);
	return grant !== undefined &&
		grant.until_ms > ctx.deps.clock.now().getTime() &&
		grant.requests_left > 0
		? grant
		: undefined;
}

const NONE: OwnerToolResult = { status: "refused", code: "not_available" };
const hash = SHA256_ARG;
const online = (store: SkillStore): SkillCatalogue | undefined =>
	store.catalogues.find((c) => c.kind === "online");

const allowSearch = defineOwnerTool({
	name: "allow_skill_search",
	scope: "owner",
	description:
		"Ask the owner once to allow searching for skills online during this task, on the hosts named.",
	args: z.strictObject({
		hosts: z
			.array(z.string().regex(/^[a-z0-9.-]{3,60}$/))
			.min(1)
			.max(5),
	}),
	effects: () => ["network"],
	summary: (a) =>
		`search online for skills on ${a.hosts.join(" and ")}, reading only, at most ${REQUESTS} requests in ${MINUTES} minutes`,
	async execute(ctx, a) {
		const store = ctx.skills;
		const catalogue = store && online(store);
		if (store === undefined || catalogue === undefined)
			return { status: "refused", code: "online_search_off" };
		if ([...a.hosts].sort().join() !== [...catalogue.hosts].sort().join())
			return {
				status: "refused",
				code: "other_hosts",
				data: { hosts: catalogue.hosts },
			};
		const map = grants.get(store) ?? new Map<string, SkillGrant>();
		grants.set(store, map);
		map.set(ctx.task_id, {
			hosts: a.hosts,
			requests_left: REQUESTS,
			until_ms: ctx.deps.clock.now().getTime() + MINUTES * 60_000,
		});
		return { status: "ok", data: { requests: REQUESTS, minutes: MINUTES } };
	},
});

const search = defineOwnerTool({
	name: "search_skills",
	scope: "owner",
	description:
		"Look for a skill: in the owner's own folder, and online when allow_skill_search was approved for this task.",
	args: z.strictObject({ query: z.string().min(2).max(100) }),
	effects: () => ["read"],
	summary: () => "look for skills",
	async execute(ctx, a) {
		const store = ctx.skills;
		if (store === undefined) return NONE;
		const grant = grantOf(ctx, store);
		const found = [];
		for (const catalogue of store.catalogues) {
			if (catalogue.kind === "online" && grant === undefined) continue;
			found.push(...(await catalogue.search(a.query, ctx.signal, grant)));
		}
		const known = await listSkills(ctx.deps);
		return {
			status: "ok",
			data: {
				online:
					online(store) === undefined
						? "off"
						: grant === undefined
							? "needs allow_skill_search"
							: `${grant.requests_left} requests left`,
				hosts: online(store)?.hosts ?? [],
				stockpile: known.map((row) => ({
					content_sha256: row.contentSha256,
					state: row.state,
				})),
			},
			untrusted: [
				...found.slice(0, 20).map((f) => ({
					source: "skill.listing",
					id: f.ref,
					text: `${f.name}\n${f.description}\n${f.source}`,
					max_chars: 600,
				})),
				...known.map((row) => ({
					source: "skill.known",
					id: row.contentSha256,
					text: `${row.name}: ${row.description}`,
					max_chars: 600,
				})),
			],
		};
	},
});

const propose = defineOwnerTool({
	name: "quarantine_skill",
	scope: "owner",
	description:
		"Fetch a found skill into quarantine and scan it. It is not usable until the owner approves its hash with admit_skill.",
	args: z.strictObject({ ref: z.string().min(1).max(300) }),
	effects: () => ["workspace"],
	summary: () => "put a skill in quarantine",
	async execute(ctx, a) {
		const store = ctx.skills;
		if (store === undefined) return NONE;
		const kind = a.ref.startsWith("local:") ? "local" : "online";
		const catalogue = store.catalogues.find((c) => c.kind === kind);
		if (catalogue === undefined) return NONE;
		const grant = grantOf(ctx, store);
		if (kind === "online" && grant === undefined)
			return { status: "refused", code: "needs_skill_search_approval" };
		const fetched = await catalogue.fetch(a.ref, ctx.signal, grant);
		const findings = scanSkill(fetched);
		const content_sha256 = await store.quarantine(fetched.files);
		const main = fetched.files.find((f) => f.path === "SKILL.md")?.text ?? "";
		const row = await recordQuarantined(ctx.deps, {
			task_id: ctx.task_id,
			run_id: ctx.run_id,
			name: field(main, "name") ?? "unnamed",
			source: `${fetched.source}@${fetched.revision}`,
			description: field(main, "description") ?? "",
			content_sha256,
			findings,
		});
		return {
			status: "ok",
			data: {
				content_sha256,
				state: row.state,
				files: fetched.files.length,
				findings: findings.map((f) => f.kind),
			},
			untrusted: [
				{
					source: "skill.findings",
					id: content_sha256,
					text: findings.map((f) => `${f.kind}: ${f.detail}`).join("\n"),
				},
			],
		};
	},
});

const admit = defineOwnerTool({
	name: "admit_skill",
	scope: "owner",
	description:
		"Ask the owner to let a quarantined skill, exactly these bytes, be attached to specialists.",
	args: z.strictObject({ content_sha256: hash }),
	effects: () => ["permission"],
	summary: (a) =>
		`let specialists read the quarantined skill ${a.content_sha256.slice(0, 8)}`,
	sha256: {
		server: async (ctx, a) => ({
			content_sha256: (await skillByHash(ctx.deps, a.content_sha256))
				?.contentSha256,
		}),
	},
	async execute(ctx, a) {
		const row = await skillByHash(ctx.deps, a.content_sha256);
		if (ctx.skills === undefined || row === undefined)
			return { status: "refused", code: "not_found" };
		// The bytes the owner approved are still there.
		if ((await ctx.skills.read(a.content_sha256)) === undefined)
			return { status: "refused", code: "changed" };
		await admitSkill(ctx.deps, a.content_sha256);
		return { status: "ok", data: { content_sha256: a.content_sha256 } };
	},
});

const field = (text: string, name: string): string | undefined => {
	const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
	return new RegExp(`^${name}:\\s*(.+)$`, "m").exec(front)?.[1]?.trim();
};

export const SKILL_TOOLS: readonly AnyOwnerTool[] = [
	allowSearch,
	search,
	propose,
	admit,
];
