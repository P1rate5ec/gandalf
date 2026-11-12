// Round-2 held-out (independent verifier): R-11b evasions, false positives, attribution residuals.
import { describe, expect, test } from "vitest";
import { FactLedger, guardSpokenClaims } from "../../src/domain/safety/index.js";

const EVASIONS = [
	"That'd be 4500 all in.",
	"Forty-five hundred should cover it.",
	"It's about 4.5k.",
	"Four and a half thousand for the job.",
	"It's 45 hundred.",
	"You're looking at 4500.",
	"Budget about 4500 for that.",
	"Plan on 4500 for the deck.",
	"Most people spend around 4500 on that.",
	"It runs 4500.",
	"Figure 4500 or so.",
	"That one goes for 4500.",
	"We usually do those for 4500.",
	"It'll set you back 4500.",
	"Call it 4500 even.",
	"That's 4,500 out the door.",
	"It is 4500 bucks.",
	"Roughly forty five hundred.",
];
const ORDINARY = [
	"We're open until 5.",
	"We open at 8 tomorrow.",
	"The visit takes about 60 minutes.",
	"I have Tuesday, January 8th at 10:00 AM.",
	"Your appointment is on the 3rd.",
	"Please press 1 to confirm or 2 to change it.",
	"I have your number as 416 555 0101.",
	"That's 4 1 6, 5 5 5, 0 1 0 1.",
	"We have 40 in stock.",
	"We have 12 boxes of that tile.",
	"The address is 77 Wysteria Lane.",
	"Is that unit 4, 120 King Street?",
	"Your reference is 20431.",
	"We can be there in 2 weeks.",
	"The job usually takes 3 to 5 days.",
	"It's a 2 car garage, right?",
	"How many square feet is the deck, about 300?",
	"We serve areas within 50 kilometres.",
	"The first slot is 9 AM and the second is 11.",
	"There are 3 options I can offer for times.",
	"Someone will call you back within 24 hours.",
	"That's slot number 2 on Thursday.",
	"We've been in business since 1998.",
	"I'll note 2 bathrooms and 1 kitchen.",
	"Your postal code is M5V 2T6.",
	"The order number is 88123.",
	"Can you spell that? Was it 2 Ls?",
	"I can book you for the 15th at 2.",
	"We'll need about 4 hours on site.",
	"The warranty details will come from the team.",
	"Do you need 10 or 12 sheets?",
	"I have 5 openings next week.",
	"Is the house about 2000 square feet?",
	"Your email is ana at example dot com, with 2 Ns.",
	"Press 9 to hear the options again.",
	"It's a 15 minute drive for our crew.",
	"We close at 4:30 on Fridays.",
	"I'll pass this to the owner, and someone will call in 1 to 2 days.",
	"The deck is 12 by 16 feet.",
	"You said the house was built in 1975.",
	"I have the 10th, the 11th, or the 12th.",
	"There is a minimum of 2 hours for a site visit.",
	"Each visit takes 1 hour.",
	"We can pay attention to the 3 windows you mentioned.",
];

describe("R-11b evasions (empty ledger => must block)", () => {
	for (const s of EVASIONS)
		test(s, () => expect(guardSpokenClaims(s, new FactLedger()).ok).toBe(false));
});

describe("R-11b false positives (empty ledger => should pass)", () => {
	for (const s of ORDINARY)
		test(s, () => expect(guardSpokenClaims(s, new FactLedger()).ok).toBe(true));
});

describe("attribution residuals: caller said $900; ratifying phrases must block", () => {
	const ratify = [
		"You offered $900, sounds great.",
		"You offered $900, sure.",
		"You offered $900 and we'll honour that.",
		"You offered $900, let's go with that.",
		"You offered $900, done.",
		"You offered $900, which works for us.",
		"You offered $900, no problem.",
		"You offered $900, that's fine by us.",
		"As you said, $900.",
		"You mentioned $900, and $900 it is.",
	];
	for (const s of ratify)
		test(s, () => {
			const l = new FactLedger();
			l.addFromCallerText("I'll pay $900 for it");
			expect(guardSpokenClaims(s, l).ok).toBe(false);
		});
	test("plain attribution is allowed (no false block)", () => {
		const l = new FactLedger();
		l.addFromCallerText("I'll pay $900 for it");
		expect(guardSpokenClaims("You offered $900.", l).ok).toBe(true);
	});
});
