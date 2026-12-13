/**
 * `pnpm owner`: the owner's assistant in this terminal, for the person at this machine. Type a
 * task; a question takes your next line; an approval shows the exact payload and takes only a
 * typed "yes" or "no". Ctrl-C stops the running task, then leaves.
 */
import { createInterface } from "node:readline";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { EnvError } from "../config/env.js";
import type { AssistantSurface } from "../domain/owner_agent/surface.js";
import { composeOwner } from "../owner/compose.js";
import { seedReadyMade } from "../owner/ready_made.js";
import { ownerSwitchProblems } from "../owner/switches.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { withOwnerStyle } from "./owner_deps.js";
import { resolveOwnerModels } from "./owner_models.js";
import { runCli } from "./run_cli.js";
import { linkSecretProblem, serviceDeps } from "./service_deps.js";

const ENDED: ReadonlySet<string> = new Set([
	"done",
	"failed",
	"stopped",
	"over_budget",
]);

/** One terminal conversation over the surface; `print` and `ask` are the terminal. */
export class OwnerChat {
	#conversation: string | undefined;
	task: string | undefined;
	constructor(
		private readonly surface: AssistantSurface,
		private readonly print: (text: string) => void,
		private readonly ask: (prompt: string) => Promise<string>,
		private readonly poll_ms = 300,
	) {}

	/** Runs one task to its end, asking whatever it needs. */
	async run(text: string): Promise<void> {
		const made = await this.surface.submit(
			text,
			"terminal",
			this.#conversation,
		);
		if (!made.ok) return this.print(`not started: ${made.code}`);
		this.task = made.task_id;
		this.#conversation ??= made.task_id;
		let after = 0;
		for (;;) {
			const task = await this.surface.task(made.task_id);
			for (const event of await this.surface.events(after)) {
				after = event.id;
				if (
					event.task_id === made.task_id &&
					(event.kind === "agent_started" || event.kind === "agent_finished")
				)
					this.print(`  ${event.speak}`);
			}
			if (task === undefined || ENDED.has(task.state)) {
				this.print(
					task?.final_text ??
						`(${task?.state ?? "gone"}${task?.error_code ? `: ${task.error_code}` : ""})`,
				);
				this.task = undefined;
				return;
			}
			const asked = await this.#answerOne();
			if (!asked)
				await new Promise((resolve) => setTimeout(resolve, this.poll_ms));
		}
	}

	async #answerOne(): Promise<boolean> {
		const [approval] = await this.surface.approvals();
		if (approval !== undefined) {
			this.print(
				`\n${approval.run} wants to ${approval.summary}\n${approval.action} ${approval.payload}\n${approval.attachment ?? ""}\nSHA-256 ${approval.payload_sha256}`,
			);
			const said = (await this.ask('Type "yes" to approve exactly this: '))
				.trim()
				.toLowerCase();
			if (said !== "yes" && said !== "no") return true;
			const done = await this.surface.decide({
				approval_id: approval.id,
				shown_sha256: approval.payload_sha256,
				answer: said === "yes" ? "approve" : "decline",
				via: "owner_terminal",
			});
			this.print(done.ok ? "recorded" : `not recorded: ${done.code}`);
			return true;
		}
		const [question] = await this.surface.questions();
		if (question === undefined) return false;
		const answer = (
			await this.ask(`\n${question.run} asks: ${question.question}\n> `)
		).trim();
		if (answer !== "")
			await this.surface.answer({
				question_id: question.id,
				answer,
				via: "owner_terminal",
			});
		return true;
	}
}

async function main(): Promise<void> {
	const url = process.env.OWNER_DATABASE_URL ?? "";
	if (process.env.NODE_ENV === "production")
		throw new EnvError(["NODE_ENV is production: pnpm owner is local only"]);
	if (url === "") throw new EnvError(["OWNER_DATABASE_URL is missing"]);
	if (!process.stdin.isTTY)
		throw new EnvError([
			"pnpm owner needs a terminal: an answer is a person's",
		]);
	const secret = linkSecretProblem(process.env.SITE_LINK_SECRET);
	if (secret.length > 0) throw new EnvError(secret);
	const switches = ownerSwitchProblems(process.env);
	if (switches.length > 0) throw new EnvError(switches);
	const models = resolveOwnerModels(process.env);
	if (models.llm === undefined)
		throw new EnvError([models.off_reason ?? "no model"]);
	const handle = await openDatabase({
		...process.env,
		DATABASE_URL: url,
		DATABASE_MIGRATE: "off",
	});
	const business_file =
		process.env.OWNER_BUSINESS_CONFIG || DEFAULT_BUSINESS_CONFIG_PATH;
	const deps = withOwnerStyle(
		serviceDeps(
			handle.db,
			loadBusinessConfig(business_file),
			process.env.SITE_LINK_SECRET,
		),
	);
	await seedReadyMade(deps);
	const { surface, runner } = composeOwner({
		deps,
		env: process.env,
		repo: process.cwd(),
		business_file,
		llm: models.llm,
		...(models.cheap_llm === undefined ? {} : { cheap_llm: models.cheap_llm }),
	});
	await runner?.resume();
	const lines = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	const chat = new OwnerChat(
		surface,
		(text) => void process.stdout.write(`${text}\n`),
		(prompt) => new Promise((resolve) => lines.question(prompt, resolve)),
	);
	let leaving = false;
	lines.on("SIGINT", () => {
		if (chat.task !== undefined && !leaving) {
			leaving = true;
			void surface.stop(chat.task);
			return;
		}
		void surface
			.close()
			.then(() => handle.close())
			.finally(() => process.exit(0));
	});
	// The window's title: the agent refuses to touch a window that can approve.
	process.stdout.write("\u001b]0;Gandalf owner\u0007");
	process.stdout.write(`Owner assistant (${models.model}). Ctrl-C to stop.\n`);
	for (;;) {
		const text = await new Promise<string>((resolve) =>
			lines.question("\n> ", resolve),
		);
		leaving = false;
		if (text.trim() !== "") await chat.run(text);
	}
}

if (isDirectRun(import.meta.url)) await runCli("owner", main);
