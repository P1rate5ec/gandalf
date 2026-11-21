// Wave 3 task 3a (K-01; plan S4; design 5.2): `scheduling.self_service_changes` accepts only
// `owner_task_only` as its outcome. The old value `caller_id_match` is still readable in a file,
// is replaced by the stricter value and is noted in `config.coerced` (audited at start-up, task
// 2a). Every other value is refused. Nothing of the file but the two keywords reaches a note.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	type CoercionNote,
	ConfigError,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { loadDemoBusiness } from "../../../src/evals/demo_business.js";
import { COERCION_KEYWORDS } from "../../../src/services/config_audit.js";

const PATH = "scheduling.self_service_changes";
const NOTE: CoercionNote = {
	path: PATH,
	from: "caller_id_match",
	to: "owner_task_only",
};
const OLD = { scheduling: { self_service_changes: "caller_id_match" } };

function refusal(raw: unknown): ConfigError {
	try {
		parseBusinessConfig(raw);
	} catch (error) {
		if (error instanceof ConfigError) return error;
		throw error;
	}
	throw new Error("expected the configuration to be refused");
}

describe("W3 3a: the self-service setting", () => {
	// Kills: the old default kept (an unset setting behaving as the weaker option: T4-1 by default).
	test("unset, the setting is owner_task_only and nothing is noted", () => {
		const config = parseBusinessConfig({});
		expect(config.scheduling.self_service_changes).toBe("owner_task_only");
		expect(config.coerced).toEqual([]);
	});

	// Kills: a note written for the value that needs no replacing.
	test("owner_task_only is kept and nothing is noted", () => {
		const config = parseBusinessConfig({
			scheduling: { self_service_changes: "owner_task_only" },
		});
		expect(config.scheduling.self_service_changes).toBe("owner_task_only");
		expect(config.coerced).toEqual([]);
	});

	// Kills: the old value passed through; the value replaced silently; a note with other words.
	test("caller_id_match is coerced to owner_task_only and noted", () => {
		const config = parseBusinessConfig(OLD);
		expect(config.scheduling.self_service_changes).toBe("owner_task_only");
		expect(config.coerced).toEqual([NOTE]);
	});

	// Kills: the coercion applied only when scheduling is enabled (the setting is read by the
	// change services whatever `enabled` says).
	test("the coercion does not depend on scheduling being enabled", () => {
		const on = parseBusinessConfig({
			locale: { timezone: "America/Toronto" },
			scheduling: {
				enabled: true,
				weekly: [{ day: 1, open: "09:00", close: "17:00" }],
				self_service_changes: "caller_id_match",
			},
		});
		expect(on.scheduling.self_service_changes).toBe("owner_task_only");
		expect(on.coerced).toEqual([NOTE]);
		expect(on.scheduling.enabled).toBe(true);
		expect(on.scheduling.weekly).toHaveLength(1);
	});

	// Kills: a transform that drops or resets the other scheduling values while replacing one.
	test("the other scheduling values of the document are kept beside the coerced one", () => {
		const config = parseBusinessConfig({
			scheduling: {
				resource_id: "estimator",
				buffer_minutes: 15,
				self_service_changes: "caller_id_match",
			},
		});
		expect(config.scheduling).toMatchObject({
			enabled: false,
			resource_id: "estimator",
			buffer_minutes: 15,
			self_service_changes: "owner_task_only",
		});
	});

	// Kills: one shared list for every load (a note leaking into the next configuration), and a
	// list or a note that a caller with a cast could change (review T2A-5, R17).
	test("the list and its note are frozen, and each load has its own list", () => {
		const coerced = parseBusinessConfig(OLD);
		expect(Object.isFrozen(coerced.coerced)).toBe(true);
		expect(Object.isFrozen(coerced.coerced[0])).toBe(true);
		expect(() =>
			(coerced.coerced as CoercionNote[]).push({ ...NOTE, path: "x" }),
		).toThrow(TypeError);
		expect(parseBusinessConfig({}).coerced).toEqual([]);
		expect(parseBusinessConfig(OLD).coerced).toEqual([NOTE]);
		expect(parseBusinessConfig(OLD).coerced).not.toBe(coerced.coerced);
	});

	// Kills: an unreadable value coerced without a trace or passed through: only the two keywords
	// are readable, everything else is refused at the setting's own path.
	test.each([
		["another word", "anyone"],
		["an empty string", ""],
		["the old value in capitals", "CALLER_ID_MATCH"],
		["the old value with a space", " caller_id_match"],
		["a number", 1],
		["a boolean", true],
		["null", null],
		["a list", ["caller_id_match"]],
		["an object", { mode: "caller_id_match" }],
	])("%s is refused at the setting's own path", (_label, value) => {
		const error = refusal({ scheduling: { self_service_changes: value } });
		expect(error.code).toBe("invalid");
		expect(error.message).toContain(PATH);
		expect(error.paths).toEqual([PATH]);
	});

	// Kills: a note whose words the start-up audit would refuse or rewrite (review T2A-4): every
	// word a 3a coercion records is on the audit's closed keyword list.
	test("the note's from and to are keywords of the start-up audit", () => {
		const [note] = parseBusinessConfig(OLD).coerced;
		expect(COERCION_KEYWORDS.has(note?.from ?? "")).toBe(true);
		expect(COERCION_KEYWORDS.has(note?.to ?? "")).toBe(true);
		expect(note?.path).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/);
	});

	// Kills: a coercion that fires on the shipped file or on the demo business (invariant 2: the
	// shipped file sets nothing; the demo already says owner_task_only).
	test("the shipped configuration and the demo business coerce nothing and are owner_task_only", () => {
		const shipped = loadBusinessConfig();
		expect(shipped.coerced).toEqual([]);
		expect(shipped.scheduling.self_service_changes).toBe("owner_task_only");
		const demo = loadDemoBusiness().config;
		expect(demo.coerced).toEqual([]);
		expect(demo.scheduling.self_service_changes).toBe("owner_task_only");
	});
});

describe("W3 3a: caller_id_match is a word of the loader only (by reading source)", () => {
	const SRC = fileURLToPath(new URL("../../../src/", import.meta.url));

	// Kills: any code path that still branches on the old value (the direct-change branch made
	// reachable again). The word may stand in the loader's input enum and in the audit's keyword
	// list, nowhere else under src/.
	test("under src/ the word appears only in config/business.ts and services/config_audit.ts", () => {
		const hits = readdirSync(SRC, { recursive: true, encoding: "utf8" })
			.filter((name) => name.endsWith(".ts"))
			.filter((name) =>
				readFileSync(join(SRC, name), "utf8").includes("caller_id_match"),
			)
			.map((name) => name.split("\\").join("/"))
			.sort();
		expect(hits).toEqual(["config/business.ts", "services/config_audit.ts"]);
	});

	// Kills: the automation registry's status note left saying that the shipped default cancels
	// or moves the appointment itself (false after this task; review W3P-10).
	test("the automation registry's note on cancel and reschedule says owner task only", () => {
		const text = readFileSync(
			join(SRC, "domain/automations/registry.ts"),
			"utf8",
		);
		expect(text).toContain(
			"cancel_appointment and reschedule_appointment exist at tier 3 and record an owner task only (K1 wave 3); nothing is changed or disclosed on the call. The offer to move first, the recorded reason and the owner alert do not exist",
		);
		expect(text).not.toContain("cancels or moves the appointment itself");
		expect(text).not.toContain("ends with it cancelled");
	});
});
