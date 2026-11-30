// td-fix F-2 (test day 2026-11-30, call 5379f151 and the website chat): asked about composite decks,
// the model looked up `services` and said "I don't have composite listed as a material", though
// the `materials` topic says composite. Root cause: the model is never told which topic ids the
// business file has; get_business_info's description gives fixed examples ("hours, service_area,
// services, warranty, payment_methods") and an unknown topic's `known_topics` comes back only
// after a miss, which `services` is not.
//
// Frozen expectation (for any business file, not by editing the test business): before any
// lookup, the model's request names every configured topic id, so a material question can reach
// the `materials` fact. Control: no topic's answer text is sent before it is looked up (business
// facts reach the model only as tool results, invariant 2).
import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { collect, type Harness, openSession } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const BUSINESSES = [
	[
		"the test drive's topics",
		{
			services: { answer: "We build decks, fences, porches and pergolas." },
			materials: {
				answer:
					"We build in western red cedar, pressure treated pine and composite.",
			},
			delivery: { answer: "We deliver materials inside our service area." },
		},
	],
	[
		"another business's topics",
		{
			flooring_options: {
				answer: "We install oak, maple and vinyl plank floors.",
			},
			wood_species: {
				answer: "Our hardwood comes in white oak and hard maple.",
			},
			colours: { answer: "Stain colours are chosen at the estimate visit." },
		},
	],
] as const;

async function firstRequest(topics: Record<string, { answer: string }>) {
	h = await openSession({
		config: { topics },
		steps: [{ events: say("Let me check.") }],
	});
	await collect(h.session.greet());
	await collect(
		h.session.handleInput({
			kind: "speech",
			text: "Do you build composite decks?",
		}),
	);
	return JSON.stringify(h.scripted.requests[0]);
}

function mentions(text: string, id: string): number {
	return [...text.matchAll(new RegExp(`\\b${id}\\b`, "g"))].length;
}

describe("F-2: the model is told which topics the business file has", () => {
	test.each(BUSINESSES)(
		"%s: every topic id is in the request",
		async (_n, topics) => {
			// Counted against the same request with no topics configured, so a generic word in
			// fixed text ("services", "materials") cannot pass for the business's own topic id.
			const without = await firstRequest({});
			await h?.close();
			const request = await firstRequest(topics);
			for (const id of Object.keys(topics))
				expect(mentions(request, id), id).toBeGreaterThan(
					mentions(without, id),
				);
		},
	);

	test.each(BUSINESSES)(
		"%s: no answer text before a lookup (control)",
		async (_n, topics) => {
			const request = await firstRequest(topics);
			for (const { answer } of Object.values(topics))
				expect(request).not.toContain(answer);
		},
	);
});
