// The interview: every question names a real open question and a fact the file can hold, and
// words that cannot be read are refused, never guessed.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
	previewFacts,
	readBusinessFile,
} from "../../../src/config/business_file.js";
import {
	INTERVIEW,
	parseAnswer,
} from "../../../src/domain/onboarding/interview.js";
import {
	placeOf,
	servesPlace,
	servesWork,
	workOf,
} from "../../../src/domain/onboarding/unanswered.js";

const SAMPLE: Record<string, string> = {
	text: "Example Builders",
	topic: "Anything we may say.",
	timezone: "America/Toronto",
	country: "ca",
	currency: "cad",
	phone: "+1 416 555 0123",
	languages: "en, FR",
	hours: "mon-fri 8-17; sat 9:00-12:30",
	dates: "2030-12-25, 2031-01-01",
};

test("each question is a registered open question, and its answer fits the file", () => {
	const open = readFileSync("docs/decisions/open_questions.md", "utf8");
	const dir = mkdtempSync(join(tmpdir(), "interview-"));
	const file = join(dir, "b.yaml");
	writeFileSync(file, "{}\n");
	try {
		const read = readBusinessFile(file);
		for (const q of INTERVIEW) {
			expect(open, q.open_question).toContain(`${q.open_question} `);
			const value = parseAnswer(q.kind, String(SAMPLE[q.kind]), "2030-01-07");
			expect(value.ok, q.path).toBe(true);
			if (!value.ok) continue;
			const preview = previewFacts(read, [
				{ path: q.path, value: value.value },
			]);
			// Hours need a time zone beside them in some files; the rest stand alone.
			expect(preview.ok ? "ok" : preview.message, q.path).toBe("ok");
		}
		expect(new Set(INTERVIEW.map((q) => q.path)).size).toBe(INTERVIEW.length);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("words that cannot be read are refused", () => {
	const ok = (kind: Parameters<typeof parseAnswer>[0], words: string) =>
		parseAnswer(kind, words, "2030-01-07").ok;
	expect(ok("hours", "whenever")).toBe(false);
	expect(ok("hours", "mon 17-9")).toBe(false);
	expect(ok("phone", "416 555 0123")).toBe(false);
	expect(ok("country", "Canada")).toBe(false);
	expect(ok("dates", "christmas")).toBe(false);
	expect(ok("text", "  ")).toBe(false);
	expect(parseAnswer("hours", "fri-mon 9-12", "2030-01-07")).toMatchObject({
		ok: true,
		value: [
			{ day: 5, open: "09:00", close: "12:00" },
			{ day: 6, open: "09:00", close: "12:00" },
			{ day: 0, open: "09:00", close: "12:00" },
			{ day: 1, open: "09:00", close: "12:00" },
		],
	});
});

test("what was asked for is one key, without numbers, streets or small words", () => {
	expect(workOf("I need my roof repaired at 12 King St")?.key).toBe(
		workOf("roof, repairing. King")?.key,
	);
	expect(workOf("416 555 0123")).toBeUndefined();
	expect(placeOf("12 King Street, Sudbury")?.label).toBe("sudbury");
	expect(placeOf("12 King Street, Sudbury")?.label).not.toContain("king");
	expect(servesWork("We build decks and fences.", "deck building")).toBe(true);
	for (const asked of ["a deck", "fence", "fencing"])
		expect(servesWork("We build decks and fences.", asked), asked).toBe(true);
	expect(servesWork("We build decks and fences.", "plumbing")).toBe(false);
	expect(servesPlace("Toronto and Etobicoke.", "toronto")).toBe(true);
});
