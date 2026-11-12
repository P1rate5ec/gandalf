import { Writable } from "node:stream";
import { describe, expect, test } from "vitest";
import { createLogger } from "../../../../src/adapters/logging/logger.js";

function capture(): {
	stream: Writable;
	lines: () => Record<string, unknown>[];
} {
	let text = "";
	const stream = new Writable({
		write(chunk, _encoding, callback) {
			text += String(chunk);
			callback();
		},
	});
	return {
		stream,
		lines: () =>
			text
				.split("\n")
				.filter((l) => l !== "")
				.map((l) => JSON.parse(l) as Record<string, unknown>),
	};
}

describe("createLogger", () => {
	test("censors secrets at top level and one level deep", () => {
		const sink = capture();
		const logger = createLogger({ level: "info" }, sink.stream);
		logger.info(
			{
				call_id: "c1",
				event: "probe",
				authorization: "Bearer SECRET-A",
				api_key: "SECRET-B",
				token: "SECRET-C",
				password: "SECRET-D",
				headers: { authorization: "Bearer SECRET-E", "x-api-key": "SECRET-F" },
				req: { api_key: "SECRET-G", token: "SECRET-H" },
			},
			"probe",
		);
		const raw = JSON.stringify(sink.lines());
		for (const s of [
			"SECRET-A",
			"SECRET-B",
			"SECRET-C",
			"SECRET-D",
			"SECRET-E",
			"SECRET-F",
			"SECRET-G",
			"SECRET-H",
		]) {
			expect(raw).not.toContain(s);
		}
		const line = sink.lines()[0];
		expect(line?.authorization).toBe("[redacted]");
		expect(line?.api_key).toBe("[redacted]");
		expect(line?.token).toBe("[redacted]");
		expect(line?.password).toBe("[redacted]");
		expect(line?.call_id).toBe("c1");
		expect(line?.event).toBe("probe");
	});

	test("emits ISO time, textual level, and honours the level threshold", () => {
		const sink = capture();
		const logger = createLogger({ level: "warn" }, sink.stream);
		logger.info("dropped");
		logger.warn({ event: "kept" });
		const lines = sink.lines();
		expect(lines).toHaveLength(1);
		expect(lines[0]?.level).toBe("warn");
		expect(String(lines[0]?.time)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		expect(lines[0]).not.toHaveProperty("pid");
		expect(lines[0]).not.toHaveProperty("hostname");
	});
});
