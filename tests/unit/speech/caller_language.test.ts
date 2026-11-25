import { describe, expect, test } from "vitest";
import {
	detectOtherLanguage,
	saysWrongNumber,
} from "../../../src/domain/speech/index.js";

describe("another language, on certainty only", () => {
	test.each([
		["Do you speak Spanish?", "spanish"],
		["Is there somebody who speaks French", "french"],
		["¿Habla español?", "spanish"],
		["Parlez-vous français ?", "french"],
		["I only speak Portuguese", "portuguese"],
	])("%s names %s", (text, asked) =>
		expect(detectOtherLanguage(text, ["en"])).toEqual({ asked }),
	);

	test.each([
		"Necesito arreglar el techo de mi casa por favor",
		"Bonjour, je voudrais une cuisine pour ma maison",
		"我需要修理屋顶",
		"Мне нужен ремонт крыши",
		"I don't speak English",
		"No hablo inglés",
	])("%s is another language, which is not named", (text) =>
		expect(detectOtherLanguage(text, ["en"])).toEqual({}),
	);

	test.each([
		"Hola",
		"I need Spanish tiles for my roof",
		"We live on Rue de la Casa in Port of Spain",
		"Mi waan fi fix di roof pon mi house",
		"My name is María José de los Santos",
		"El Dorado Los Angeles Las Vegas",
		"para para",
		"Yes please",
		"",
		"416 555 0123",
	])("%j says nothing", (text) =>
		expect(detectOtherLanguage(text, ["en"])).toBeUndefined(),
	);

	test("a configured language is not another language", () => {
		expect(detectOtherLanguage("Do you speak Spanish?", ["en", "es"])).toBe(
			undefined,
		);
		expect(
			detectOtherLanguage("Necesito arreglar el techo de mi casa", [
				"en",
				"es",
			]),
		).toBeUndefined();
		expect(detectOtherLanguage("我需要修理屋顶", ["en", "zh"])).toBeUndefined();
	});
});

describe("a wrong number, and nothing else", () => {
	test.each([
		"Sorry, wrong number.",
		"Oh sorry, I must have dialed the wrong number, bye",
		"Wrong number",
		"I think I have the wrong number. Sorry about that.",
	])("%s", (text) => expect(saysWrongNumber(text)).toBe(true));
	test.each([
		"Wrong number? No, I need a roof",
		"You have the wrong number on my invoice",
		"I think you called the wrong number, I need a quote",
		"hello",
	])("not %s", (text) => expect(saysWrongNumber(text)).toBe(false));
});
