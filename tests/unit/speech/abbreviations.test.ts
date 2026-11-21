import { describe, expect, test } from "vitest";
import { noteKinds, say } from "./support.js";

describe("abbreviations and symbols: only where position decides", () => {
	test.each([
		["12 Main St.", "twelve Main Street."],
		["12 Main St, Kingston", "twelve Main Street, Kingston"],
		["12 Main St. is close", "twelve Main Street is close"],
		["1 2 3 4 5 Main St", "one two three four five Main Street"],
		["12 5th St", "twelve fifth Street"],
		["14 N. Hope Rd", "fourteen N. Hope Road"],
		["45 Hope Rd", "forty-five Hope Road"],
		["12 St. James Rd", "twelve Saint James Road"],
		["12 Main St. Kingston", "twelve Main Street. Kingston"],
		// SPR-28: a weekday after "a.m." does not start a sentence.
		["at 10 a.m. Monday", "at ten in the morning Monday"],
		["7 Ocean View Ave.", "seven Ocean View Avenue."],
		["100 King Dr", "one hundred King Drive"],
		["5 Oak Ln", "five Oak Lane"],
		["3 Elm Ct", "three Elm Court"],
		["22 Sunset Blvd", "twenty-two Sunset Boulevard"],
		["Hwy 2000", "Highway two thousand"],
		["Apt 4B", "Apartment four B"],
		["Ste 200", "Suite two hundred"],
		["St. Mary's Church", "Saint Mary's Church"],
		["at St. Ann's Bay", "at Saint Ann's Bay"],
		["Dr. Brown called", "Doctor Brown called"],
		["approx. 3 weeks", "approximately three weeks"],
		["approx 3 weeks", "approximately three weeks"],
		["Your appt. is set", "Your appointment is set"],
		["two appts", "two appointments"],
		["qty 5", "quantity five"],
		["w/ tax", "with tax"],
		["w/o tax", "without tax"],
		["w/5 posts", "with five posts"],
		["Tom & Sons", "Tom and Sons"],
		["A&B", "A and B"],
		["2 @ $5.00", "two at five dollars"],
		["and/or", "and or"],
		["#12", "number twelve"],
	])("%s", (written, spoken) => {
		expect(say(written)).toBe(spoken);
	});

	test("an ambiguous abbreviation is left alone and noted", () => {
		expect(say("Main St. Kingston")).toBe("Main St. Kingston");
		expect(noteKinds("Main St. Kingston")).toEqual(["ambiguous_abbreviation"]);
		expect(say("est. 2 hrs")).toBe("est. two hours");
		expect(noteKinds("est. 2 hrs")).toEqual(["ambiguous_abbreviation"]);
	});

	test.each([["kitchen/bath"], ["a/c"], ["C#"], ["me@"], ["#"]])(
		"left exactly as written: %s",
		(written) => {
			expect(say(written)).toBe(written);
		},
	);
});
