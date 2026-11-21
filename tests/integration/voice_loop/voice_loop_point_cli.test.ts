// A pass means every script reached its point (review VLR-21). A call that ends before every step
// of its script was played (the brain hung up, a limit closed it, the script's own hang-up came
// early) is `cut_short` and fails `scripts_cut_short`; and the totals a run must produce (caller
// turns sent, read-backs checked, barge-ins made, hang-ups made), computed from the plan, are a
// second line of defence. The reviewer's three reproductions, each of which passed before.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	notHolding,
	type RunBrain,
	runBrain,
	runbookCommand,
	runCli,
} from "./cli_run.js";
import { endLine, type Hostile, hostile, sayLine } from "./hostile_server.js";

const LONG = 240_000;

let brain: RunBrain | undefined;
let server: Hostile | undefined;
let dir: string | undefined;
afterEach(async () => {
	await brain?.close();
	brain = undefined;
	await server?.close();
	server = undefined;
	if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

const ANSWER = [
	"We build decks and fences for homeowners.",
	"Our team also handles patios and repairs.",
	"Ask me anything else you like.",
];
const HANGUP = { type: "action", action: { kind: "hangup" } };

/**
 * A plausible fake: it answers every input with three sentences and accepts every report, but
 * hangs up on the first input of the scripts named. The script of a call is read from its
 * provider call id ("<script>:<run>:<pass>").
 */
async function hangsUpOn(scripts: readonly string[]): Promise<Hostile> {
	let current = "";
	return hostile((route, turn, body) => {
		if (route === "calls") {
			current =
				(JSON.parse(body) as { provider_call_id: string }).provider_call_id
					.split(":")
					.at(0) ?? "";
			return undefined;
		}
		if (route !== "input") return undefined;
		if (scripts.includes(current))
			return {
				lines: [sayLine(turn, "Thanks, goodbye."), HANGUP, endLine(turn)],
			};
		return {
			lines: [...ANSWER.map((text) => sayLine(turn, text)), endLine(turn)],
		};
	});
}

describe("a brain that ends the call before the script reaches its point", () => {
	test(
		"the runbook's command, live, against a brain that hangs up before every read-back and every mid-turn hang-up: exit 1, scripts_cut_short and the missing totals named",
		async () => {
			server = await hangsUpOn(["phone_number_corrected", "hangup_mid_turn"]);
			dir = await mkdtemp(join(tmpdir(), "nick-voice-loop-"));
			const out = join(dir, "report.json");
			const { code, out: text } = await runCli([
				...(await runbookCommand(server.base)),
				"--out",
				out,
			]);
			expect(code).toBe(1);
			expect(notHolding(text)).toEqual([
				["FAIL", "scripts_cut_short"],
				["FAIL", "caller_turns_sent"],
				["FAIL", "read_backs_checked"],
				["FAIL", "hangups_made"],
			]);
			expect(text).toContain(
				"FAIL    scripts_cut_short: observed 20, limit at most 0 (phone_number_corrected 10, hangup_mid_turn 10)\n",
			);
			expect(text).toContain(
				"FAIL    read_backs_checked: observed 0, limit at least 10\n",
			);
			expect(text).toContain(
				"FAIL    hangups_made: observed 0, limit at least 10\n",
			);
			expect(text).toContain(
				"PASS    barge_ins_made: observed 40, limit at least 40\n",
			);
			expect(text).toContain(
				"voice:loop: phone_number_corrected: CUT SHORT after 1 of 2 step(s): the call ended (assistant_hangup; the brain's end reason: provider_failure) before the script reached its point (scripts_cut_short)\n",
			);
			expect(text).toContain(
				"calls 70 (completed 50, failed 0, cut short 20);",
			);
			expect(text).toMatch(/\nverdict: FAIL \(live model, as declared/);
			const file = JSON.parse(await readFile(out, "utf8"));
			expect(file.schema_version).toBe(4);
			expect(file.calls).toEqual({
				total: 70,
				completed: 50,
				failed: 0,
				call_limited: 0,
				cut_short: 20,
			});
			const cut = file.run.scripts.filter(
				(s: { outcome: string }) => s.outcome === "cut_short",
			);
			expect(cut).toHaveLength(20);
			expect(cut[0]).toMatchObject({
				name: "phone_number_corrected",
				steps_played: 1,
				steps_required: 2,
				cut_short: {
					steps_played: 1,
					steps: 2,
					end_reason: "assistant_hangup",
				},
			});
			expect(file.expected).toEqual({
				planned: {
					steps: 190,
					caller_turns: 190,
					read_backs: 10,
					barge_ins: 40,
					hangups: 10,
				},
				not_played: {
					steps: 0,
					caller_turns: 0,
					read_backs: 0,
					barge_ins: 0,
					hangups: 0,
				},
				required: {
					steps: 190,
					caller_turns: 190,
					read_backs: 10,
					barge_ins: 40,
					hangups: 10,
				},
			});
		},
		LONG,
	);

	test(
		"scripted, --repeat 10, a brain that hangs up in the greeting of every call: exit 1, every call cut short, no caller turn sent",
		async () => {
			server = await hostile((route, turn) =>
				route === "calls"
					? {
							lines: [
								{
									type: "call",
									call_id: "00000000-0000-4000-8000-0000000000aa",
								},
								sayLine(turn, "Hello."),
								HANGUP,
								endLine(turn),
							],
						}
					: undefined,
			);
			const { code, out } = await runCli([
				"--base-url",
				server.base,
				"--brain-model",
				"scripted",
				"--repeat",
				"10",
			]);
			expect(code).toBe(1);
			expect(notHolding(out).map(([, name]) => name)).toEqual([
				"scripts_cut_short",
				"caller_turns_sent",
				"read_backs_checked",
				"barge_ins_made",
				"hangups_made",
			]);
			expect(out).toMatch(
				/^FAIL {4}scripts_cut_short: observed 70, limit at most 0 \(plain_enquiry 10, /m,
			);
			expect(out).toContain(
				"FAIL    caller_turns_sent: observed 0, limit at least 190\n",
			);
			expect(out).toContain(
				"voice:loop: plain_enquiry: CUT SHORT after 0 of 2 step(s): the call ended (assistant_hangup; the brain's end reason: provider_failure) before the script reached its point (scripts_cut_short)\n",
			);
		},
		LONG,
	);

	test(
		"the real brain app with max_turns 2, the runbook's command: exit 1, the scripts the brain's limit closed are named",
		async () => {
			brain = await runBrain({ limits: { max_turns: 2 }, passes: 10 });
			const { code, out } = await runCli(await runbookCommand(brain.base));
			expect(code).toBe(1);
			expect(notHolding(out).map(([, name]) => name)).toContain(
				"scripts_cut_short",
			);
			expect(out).toMatch(
				/^FAIL {4}scripts_cut_short: observed \d+, limit at most 0 \(.*silence 10/m,
			);
			expect(out).toMatch(
				/voice:loop: silence: CUT SHORT after 3 of 4 step\(s\): the call ended \([a-z_]+; the brain's end reason: limit_reached\)/,
			);
		},
		LONG,
	);
});
