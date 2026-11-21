// Review DR2-2: what a live brain's model settings lack is decided by a pure function that
// builds no client (a client factory logs a model id it does not know, which broke `--json`
// and printed a value). `resolveLiveModel` calls it, so the two cannot disagree; its own
// tests are untouched. `unknownModelVariables` names the VARIABLE of an id the capability
// table does not know, never the id.
import { describe, expect, test } from "vitest";
import {
	liveModelMissing,
	resolveLiveModel,
	unknownModelVariables,
} from "../../../src/cli/live_model.js";

const KNOWN = "claude-haiku-5-5";
const good = {
	LLM_PROVIDER: "anthropic",
	ANTHROPIC_API_KEY: "k",
	LLM_MODEL: KNOWN,
};

describe("liveModelMissing", () => {
	test("nothing missing for a real provider with its key and model", () => {
		expect(liveModelMissing(good)).toEqual([]);
	});
	test.each([
		[{}],
		[{ LLM_PROVIDER: "scripted" }],
		[{ ...good, ANTHROPIC_API_KEY: "" }],
		[{ ...good, LLM_MODEL: undefined }],
		[{ LLM_PROVIDER: "anthropic" }],
	])("%j: the same list resolveLiveModel answers with", (source) => {
		const resolved = resolveLiveModel(source);
		const missing = liveModelMissing(source);
		expect(missing.length).toBeGreaterThan(0);
		expect(resolved).toEqual({ ok: false, missing });
	});
	test("it writes nothing to the console, whatever the model id", () => {
		const seen: unknown[] = [];
		const original = {
			log: console.log,
			warn: console.warn,
			error: console.error,
		};
		console.log =
			console.warn =
			console.error =
				(...args) => {
					seen.push(args);
				};
		try {
			liveModelMissing({ ...good, LLM_MODEL: "no-such-model-zz" });
			unknownModelVariables({ ...good, LLM_MODEL: "no-such-model-zz" });
		} finally {
			Object.assign(console, original);
		}
		expect(seen).toEqual([]);
	});
});

describe("unknownModelVariables", () => {
	test("none when every set id is in the capability table", () => {
		expect(
			unknownModelVariables({ ...good, REPLY_JUDGE_MODEL: KNOWN }),
		).toEqual([]);
		expect(unknownModelVariables({})).toEqual([]);
	});
	test("the variable's name for an id the table does not know", () => {
		expect(
			unknownModelVariables({ ...good, LLM_MODEL: "no-such-model-zz" }),
		).toEqual(["LLM_MODEL"]);
		expect(
			unknownModelVariables({ ...good, REPLY_JUDGE_MODEL: "no-such-model-zz" }),
		).toEqual(["REPLY_JUDGE_MODEL"]);
	});
});
