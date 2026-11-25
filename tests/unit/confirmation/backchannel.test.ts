import { expect, test } from "vitest";
import { isBackchannel } from "../../../src/domain/confirmation/index.js";

test.each([
	"Mm-hm.",
	"mhm",
	"Uh-huh",
	"okay",
	"OK.",
	"Right, right.",
	"Alright okay",
])("%s says go on", (text) => expect(isBackchannel(text)).toBe(true));
test.each([
	"yes",
	"no",
	"uh-uh",
	"uh",
	"",
	"okay?",
	"okay book it",
	"that's right",
	"no right",
	"yeah",
	"sure",
	"right right right right right",
])("%j does not", (text) => expect(isBackchannel(text)).toBe(false));
