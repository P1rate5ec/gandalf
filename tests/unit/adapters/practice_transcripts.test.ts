// The child's practice transcripts are read line by line, checked and capped (D-164).
import { expect, test } from "vitest";
import { transcriptsOf } from "../../../src/adapters/practice/child.js";

test("only well formed lines are kept, and long ones are cut", () => {
	const got = transcriptsOf([
		{
			name: "warranty",
			question: "What warranty do you give?",
			lines: [
				{ who: "caller", text: "What warranty do you give?" },
				{ who: "system", text: "not a speaker" },
				{ who: "receptionist", text: "x".repeat(5000) },
				"junk",
			],
		},
		{ name: 3, question: "no", lines: [] },
		null,
	]);
	expect(got).toHaveLength(1);
	expect(got[0]?.lines.map((l) => l.who)).toEqual(["caller", "receptionist"]);
	expect(got[0]?.lines[1]?.text).toHaveLength(2000);
	expect(transcriptsOf("nope")).toEqual([]);
});
