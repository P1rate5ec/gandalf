import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../../../src/adapters/hash/sha256.js";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimHasher,
	type ClaimPlan,
	type ClaimPlannerDeps,
	claimSendPayloadSchema,
	sendEffectSchema,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	canonicalPayload,
	claimPayloadHash,
} from "../../../../src/domain/automations/engine/claim_payload_hash.js";
import { stablePayloadHash } from "../../../../src/domain/confirmation/hash.js";
import {
	approvalOf,
	atInstant,
	type ClaimObj,
	canonicalJson,
	claimFor,
	dispositions,
	EMAIL_A,
	NIGHT,
	onFailureOf,
	otherHasher,
	ownerTasksOf,
	PHONE_A,
	PHONE_B,
	PLAN_DEPS,
	planOf,
	referenceDecision,
	refHasher,
	refPayload,
	refSha,
	sendsOf,
	spyHasher,
} from "../../../support/claim_world.js";
import { at, type Json, type Obj, pick, seeded } from "./fixtures.js";

/*
 * E-27: a tier-4 send transmits exactly the payload that was hashed (message, address,
 * channel, sender, template version) under an idempotency key that is unique in the
 * database; the payload hash is SHA-256.
 *
 * Rulings (contract C9), for the coordinator to confirm:
 *   - the payload is one object, { message, to: { address, channel }, sender,
 *     template_version }: the message as the candidate gives it, the normalised address
 *     and channel, the business name (null only for the owner alert), and the message's
 *     template version (null when it has none). These are the parts the engine's own
 *     approval check covers (ruling S4);
 *   - the hash is SHA-256 over the UTF-8 bytes of the payload's canonical JSON (keys
 *     sorted by code unit at every level, no white space, the canonical form of
 *     src/domain/confirmation/hash.ts), as 64 lower-case hex characters.
 *     src/domain/confirmation/hash.ts (FNV-1a) is not changed, and the engine's decide()
 *     goes on comparing its own hash;
 *   - (coordinator's ruling B) no SHA-256 is written by hand and the domain imports no
 *     Node built-in, so the work is in three parts: canonicalPayload (pure, in the
 *     domain) gives the exact text that is hashed and is pinned here letter for letter,
 *     with no crypto; sha256Hex (src/adapters/hash/sha256.ts, node:crypto) hashes a
 *     text; the planner is handed its hasher (planClaim's second argument, the
 *     contract's ClaimPlannerDeps) and calls it on nothing but the canonical form of
 *     the payload it returns. claimPayloadHash(payload, hash) is
 *     hash(canonicalPayload(payload));
 *   - the hasher is a second argument, not a member of the input: the input is
 *     untrusted data (it is read from the queue and the database, and the sweep drops
 *     junk into every slot of it), and a function must never arrive that way. Trusted
 *     code and untrusted data stay apart, the input stays plain data, and planClaim
 *     stays total: a hasher that throws, or answers anything but 64 lower-case hex
 *     characters, sends nothing (`hash_unavailable`);
 *   - a hash is never trusted across algorithms: a planner handed another hasher than
 *     the one the approval was made with finds no approval of this payload;
 *   - EVERY send carries the payload and its SHA-256, tier 4 or not, and the runner
 *     transmits that object (claim_run.test.ts). Where the trigger needs the owner's
 *     approval per send, the approval must also record `payload_sha256`, equal to the
 *     hash of the payload about to be transmitted; anything else is no send
 *     (`payload_hash_mismatch`);
 *   - while no approval stands, the plan asks for one and names both hashes;
 *   - a message is plain data (text, finite numbers, booleans, null, lists, plain
 *     objects) or it is not sent: what cannot be written down exactly cannot be hashed
 *     and transmitted as the same thing. The engine already refuses such a message for
 *     a customer; for the owner alert, whose message the engine reads only in part, the
 *     planner refuses it (and the urgent task is raised).
 *
 * Wrong implementations these cases must kill:
 *   M1 hashes the fields in the order they happen to be written (or a different object
 *      than the one it puts in the effect);
 *   M2 keeps FNV-1a, or truncates SHA-256;
 *   M3 sends a tier-4 message on the engine's hash alone (no SHA-256 on the approval);
 *   M4 compares hashes loosely (case, white space, a prefix);
 *   M5 hashes the address as read, and transmits the normalised one;
 *   M6 hashes with a hasher of its own rather than the one it is handed, or trusts the
 *      approval's hash without computing its own;
 *   M7 calls the hasher on something else (the payload written another way, a part of
 *      it, the address, the message text), or when nothing is to be sent;
 *   M8 lets a broken hasher throw out of planClaim, or sends on its junk.
 */

const TIER4 = "referral_after_job";
const TIER4_B = "repeat_customer_offer";
const PLAIN = "estimate_day_2_5_10";

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

const GOLDEN: Obj = {
	message: {
		template_id: "tpl_demo",
		template_version: "tv-1",
		facts: { first_name: "Pat", amount_minor: 12500 },
	},
	to: { address: PHONE_A, channel: "sms" },
	sender: "Example Renovations",
	template_version: "tv-1",
};
const GOLDEN_HASH =
	"2264b7286808069fe6c096bbc9c276f66254ccd9a6367e0c83cf9aa920b12be1";
const GOLDEN_UNICODE: Obj = {
	sender: null,
	message: { é: "ü ☃" },
	to: { address: EMAIL_A, channel: "email" },
	template_version: null,
};
const GOLDEN_UNICODE_HASH =
	"0f8ca96273e32faab107cc7494ba87e17218165699a6b14d142308c0ca603e3a";

function reversed(value: Json): Json {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map(reversed);
	return Object.fromEntries(
		Object.entries(value)
			.reverse()
			.map(([key, item]) => [key, reversed(item)]),
	);
}

function randomJson(random: () => number, depth = 0): Json {
	const roll = random();
	if (depth > 3 || roll < 0.35)
		return pick<Json>(random, [
			null,
			true,
			false,
			0,
			-1,
			12.5,
			1e21,
			"",
			"plain",
			"é ü ☃ \u{1f600}",
			'quote " and \\ slash',
			"line\nbreak\ttab",
			" ",
			"+12025550123",
		]);
	if (roll < 0.6)
		return Array.from({ length: Math.floor(random() * 4) }, () =>
			randomJson(random, depth + 1),
		);
	const keys = ["b", "a", "Z", "é", "10", "9", "", "a b", "__proto__x"];
	const out: Obj = {};
	const count = Math.floor(random() * 5);
	for (let i = 0; i < count; i++)
		out[pick(random, keys)] = randomJson(random, depth + 1);
	return out;
}

const GOLDEN_CANONICAL =
	'{"message":{"facts":{"amount_minor":12500,"first_name":"Pat"},"template_id":"tpl_demo","template_version":"tv-1"},"sender":"Example Renovations","template_version":"tv-1","to":{"address":"+12025550123","channel":"sms"}}';
const GOLDEN_UNICODE_CANONICAL =
	'{"message":{"é":"ü ☃"},"sender":null,"template_version":null,"to":{"address":"pat.example@example.com","channel":"email"}}';

describe("E-27: canonicalPayload is the exact text that is hashed (no crypto)", () => {
	it("writes a known payload letter for letter: keys sorted at every depth, no white space", () => {
		expect(canonicalPayload(GOLDEN)).toBe(GOLDEN_CANONICAL);
		expect(canonicalPayload(GOLDEN_UNICODE)).toBe(GOLDEN_UNICODE_CANONICAL);
		expect(canonicalPayload(reversed(GOLDEN))).toBe(GOLDEN_CANONICAL);
		expect(canonicalPayload(reversed(GOLDEN_UNICODE))).toBe(
			GOLDEN_UNICODE_CANONICAL,
		);
	});

	it.each([
		[
			{ b: 1, a: 2, B: 3, 10: 4, 9: 5, "": 6 },
			'{"":6,"10":4,"9":5,"B":3,"a":2,"b":1}',
		],
		[{ list: [3, 1, 2, [], {}, null] }, '{"list":[3,1,2,[],{},null]}'],
		[
			{ text: 'quote " and \\ slash\nline\ttab' },
			'{"text":"quote \\" and \\\\ slash\\nline\\ttab"}',
		],
		[{ n: [0, -1, 12.5, 1e21, 1e-7] }, '{"n":[0,-1,12.5,1e+21,1e-7]}'],
		[{ flags: [true, false] }, '{"flags":[true,false]}'],
		[{ é: "\u{1f600}", e: "☃" }, '{"e":"☃","é":"\u{1f600}"}'],
	] as const)("writes %j as %s", (value, text) => {
		expect(canonicalPayload(value)).toBe(text);
	});

	it("is the canonical JSON of the tests' own writer on a few hundred seeded payloads, in any key order", () => {
		const random = seeded(2710);
		for (let i = 0; i < 400; i++) {
			const payload: Obj = {
				message: randomJson(random),
				to: { address: PHONE_A, channel: "sms" },
				sender: "Example Renovations",
				template_version: null,
			};
			expect(canonicalPayload(payload)).toBe(canonicalJson(payload));
			expect(canonicalPayload(reversed(payload))).toBe(canonicalJson(payload));
			expect(JSON.parse(canonicalPayload(payload))).toEqual(payload);
		}
	});

	it("is the same on every call and leaves the payload as it was", () => {
		const payload = Object.freeze(structuredClone(GOLDEN));
		const before = JSON.stringify(payload);
		expect(canonicalPayload(payload)).toBe(canonicalPayload(payload));
		expect(JSON.stringify(payload)).toBe(before);
	});
});

describe("E-27: sha256Hex (src/adapters/hash/sha256.ts) is SHA-256, checked against node:crypto", () => {
	it("gives the published SHA-256 of the empty text and of abc", () => {
		expect(sha256Hex("")).toBe(
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		);
		expect(sha256Hex("abc")).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		);
	});

	it("gives the golden hashes of the golden canonical texts (UTF-8 bytes)", () => {
		expect(sha256Hex(GOLDEN_CANONICAL)).toBe(GOLDEN_HASH);
		expect(sha256Hex(GOLDEN_UNICODE_CANONICAL)).toBe(GOLDEN_UNICODE_HASH);
		expect(claimPayloadHash(GOLDEN, sha256Hex)).toBe(GOLDEN_HASH);
		expect(claimPayloadHash(GOLDEN_UNICODE, sha256Hex)).toBe(
			GOLDEN_UNICODE_HASH,
		);
	});

	it("agrees with node:crypto on a few hundred seeded texts", () => {
		const random = seeded(2713);
		for (let i = 0; i < 300; i++) {
			const text = canonicalJson(randomJson(random));
			expect(sha256Hex(text)).toBe(refHasher(text));
			expect(sha256Hex(text)).toMatch(/^[0-9a-f]{64}$/);
		}
		const long = "é☃\u{1f600}".repeat(5000);
		expect(sha256Hex(long)).toBe(refHasher(long));
	});

	it("the planner handed sha256Hex names the same hashes as the tests' own SHA-256", () => {
		for (const id of [PLAIN, "owner_alert"]) {
			const claim = claimFor(id);
			const [send] = sendsOf(planOf(planClaim, claim, { hash: sha256Hex }));
			expect(send?.payload_hash).toBe(refSha(refPayload(claim)));
		}
		const tier4 = claimFor(TIER4);
		tier4.facts.approval = approvalOf(tier4);
		expect(sendsOf(planOf(planClaim, tier4, { hash: sha256Hex }))).toHaveLength(
			1,
		);
	});
});

describe("E-27: claimPayloadHash is the hasher's answer for the canonical payload", () => {
	it("gives the known SHA-256 of a known payload (64 lower-case hex characters)", () => {
		expect(refSha(GOLDEN)).toBe(GOLDEN_HASH);
		expect(refHasher(GOLDEN_CANONICAL)).toBe(GOLDEN_HASH);
		expect(claimPayloadHash(GOLDEN, refHasher)).toBe(GOLDEN_HASH);
		expect(claimPayloadHash(GOLDEN_UNICODE, refHasher)).toBe(
			GOLDEN_UNICODE_HASH,
		);
		expect(claimPayloadHash(GOLDEN, refHasher)).toMatch(/^[0-9a-f]{64}$/);
	});

	it("asks the hasher it is handed, once, for the canonical text, and answers what it answers", () => {
		const seen: unknown[] = [];
		const answer = claimPayloadHash(reversed(GOLDEN), (canonical: string) => {
			seen.push(canonical);
			return "the hasher's answer";
		});
		expect(seen).toEqual([GOLDEN_CANONICAL]);
		expect(answer).toBe("the hasher's answer");
		expect(claimPayloadHash(GOLDEN, otherHasher)).toBe(
			otherHasher(GOLDEN_CANONICAL),
		);
		expect(claimPayloadHash(GOLDEN, otherHasher)).not.toBe(GOLDEN_HASH);
	});

	/* Kills M2. */
	it("is not the FNV-1a hash of src/domain/confirmation/hash.ts, nor a prefix of anything", () => {
		const fnv = stablePayloadHash(GOLDEN);
		expect(fnv).toMatch(/^[0-9a-f]{16}$/);
		expect(claimPayloadHash(GOLDEN, refHasher)).not.toContain(fnv);
		expect(claimPayloadHash(GOLDEN, refHasher)).toHaveLength(64);
	});

	/* Kills M1. */
	it("does not depend on the order the keys were written in, at any depth", () => {
		expect(claimPayloadHash(reversed(GOLDEN), refHasher)).toBe(GOLDEN_HASH);
		const random = seeded(2711);
		for (let i = 0; i < 200; i++) {
			const payload = {
				message: randomJson(random),
				to: { address: PHONE_A, channel: "sms" },
				sender: "Example Renovations",
				template_version: null,
			};
			expect(claimPayloadHash(reversed(payload), refHasher)).toBe(
				claimPayloadHash(payload, refHasher),
			);
		}
	});

	it("agrees with an independent SHA-256 (node:crypto) on a few hundred seeded payloads", () => {
		const random = seeded(2712);
		for (let i = 0; i < 400; i++) {
			const payload: Obj = {
				message: randomJson(random),
				to: {
					address: pick(random, [PHONE_A, PHONE_B, EMAIL_A]),
					channel: pick(random, ["sms", "email"]),
				},
				sender: pick<Json>(random, [null, "Example Renovations", "É & Sons"]),
				template_version: pick<Json>(random, [null, "tv-1", "2"]),
			};
			expect(claimPayloadHash(payload, refHasher)).toBe(refSha(payload));
		}
	});

	it.each([
		[
			"a fact of the message",
			(p: Obj) => {
				((p.message as Obj).facts as Obj).first_name = "Sam";
			},
		],
		[
			"an amount in the message",
			(p: Obj) => {
				((p.message as Obj).facts as Obj).amount_minor = 12501;
			},
		],
		[
			"a number written as text",
			(p: Obj) => {
				((p.message as Obj).facts as Obj).amount_minor = "12500";
			},
		],
		[
			"a field added to the message",
			(p: Obj) => {
				(p.message as Obj).note = "";
			},
		],
		[
			"the address",
			(p: Obj) => {
				(p.to as Obj).address = PHONE_B;
			},
		],
		[
			"the channel",
			(p: Obj) => {
				(p.to as Obj).channel = "email";
			},
		],
		[
			"the sender",
			(p: Obj) => {
				p.sender = "Example Renovations ";
			},
		],
		[
			"no sender",
			(p: Obj) => {
				p.sender = null;
			},
		],
		[
			"the template version",
			(p: Obj) => {
				p.template_version = "tv-2";
			},
		],
		[
			"no template version",
			(p: Obj) => {
				p.template_version = null;
			},
		],
	] as const)("changes when %s changes", (_, change) => {
		const changed = structuredClone(GOLDEN);
		change(changed);
		expect(claimPayloadHash(changed, refHasher)).not.toBe(GOLDEN_HASH);
		expect(claimPayloadHash(changed, refHasher)).toBe(refSha(changed));
	});

	it("is the same on every call and leaves the payload as it was", () => {
		const payload = Object.freeze(structuredClone(GOLDEN));
		const before = JSON.stringify(payload);
		expect(claimPayloadHash(payload, refHasher)).toBe(
			claimPayloadHash(payload, refHasher),
		);
		expect(JSON.stringify(payload)).toBe(before);
	});
});

describe("E-27: every send carries exactly the payload that was hashed", () => {
	it.each([
		[PLAIN, "sms"],
		["review_after_completion", "email"],
		["owner_alert", "sms"],
	] as const)(
		"%s by %s: the payload's parts, its SHA-256, the row's key",
		(id, channel) => {
			const claim = claimFor(id, { channel });
			at(claim.facts.candidate, "message").facts = { first_name: "Pat" };
			at(claim.facts.candidate, "message").layout = {
				lines: [1, 2, { x: null }],
			};
			const [send] = sendsOf(plan(claim));
			expect(send).toBeDefined();
			expect(sendEffectSchema.safeParse(send).success).toBe(true);
			expect(claimSendPayloadSchema.safeParse(send?.payload).success).toBe(
				true,
			);
			expect(send?.payload).toEqual(refPayload(claim));
			expect(send?.payload.message).toEqual(
				at(claim.facts.candidate, "message"),
			);
			expect(send?.payload_hash).toBe(refSha(send?.payload as Json));
			expect(send?.payload_hash).toBe(
				claimPayloadHash(send?.payload, refHasher),
			);
			expect(send?.idempotency_key).toBe(claim.row.idempotency_key);
			expect(send?.approval_id).toBeNull();
			expect(send?.on_failure).toEqual(onFailureOf(claim));
		},
	);

	/* Kills M5: the hash covers the address that is transmitted, the normalised one. */
	it("the hash covers the normalised address, the one transmitted", () => {
		const claim = claimFor(PLAIN);
		at(claim.facts.candidate, "contact").address = "+1 (202) 555-0123";
		claim.row.address = "+1 (202) 555-0123";
		const [send] = sendsOf(plan(claim));
		expect(send?.payload.to.address).toBe(PHONE_A);
		expect(send?.payload_hash).toBe(refSha(send?.payload as Json));
		const canonical = claimFor(PLAIN);
		expect(send?.payload_hash).toBe(refSha(refPayload(canonical)));
	});
});

describe("E-27: a message that is not plain data is never sent", () => {
	it.each([
		["a date", (): unknown => new Date(0)],
		["a function", (): unknown => () => "text"],
		["a symbol", (): unknown => Symbol("x")],
		["not a number", (): unknown => Number.NaN],
		["an infinite number", (): unknown => Number.POSITIVE_INFINITY],
		["a big integer", (): unknown => 10n],
		[
			"an object with a prototype",
			(): unknown => Object.create({ inherited: 1 }),
		],
		[
			"an accessor",
			(): unknown =>
				Object.defineProperty({}, "body", {
					enumerable: true,
					get: () => "one thing now, another later",
				}),
		],
	] as const)("the owner alert with %s in its message", (_, make) => {
		const claim = claimFor("owner_alert") as unknown as {
			facts: { candidate: { message: Record<string, unknown> } };
		};
		claim.facts.candidate.message.extra = { nested: [make()] };
		const result = planClaim(claim, PLAN_DEPS);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toHaveLength(1);
		expect(dispositions(result)[0]?.kind).toBe("skip");
		expect(ownerTasksOf(result)).toHaveLength(1);
	});

	it.each([
		["a date", (): unknown => new Date(0)],
		["a function", (): unknown => () => "text"],
		["not a number", (): unknown => Number.NaN],
	] as const)("a customer message with %s in it", (_, make) => {
		const claim = claimFor(PLAIN) as unknown as {
			facts: { candidate: { message: Record<string, unknown> } };
		};
		claim.facts.candidate.message.extra = { nested: [make()] };
		const result = planClaim(claim, PLAN_DEPS);
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toHaveLength(1);
	});
});

describe.each([TIER4, TIER4_B])("E-27: the tier-4 send %s", (id) => {
	it("with no approval, asks for one and names both hashes; nothing is sent", () => {
		const claim = claimFor(id);
		const reference = referenceDecision(claim);
		expect(reference.outcome).toBe("needs_approval");
		const result = plan(claim);
		expect(sendsOf(result)).toEqual([]);
		expect(result.effects).toEqual([
			{
				kind: "await_approval",
				idempotency_key: claim.row.idempotency_key,
				payload_hash: reference.payload_hash,
				payload_sha256: refSha(refPayload(claim)),
			},
		]);
	});

	it("with an approval of exactly this payload, sends it: approved hash = hash of what is transmitted", () => {
		const claim = claimFor(id);
		claim.facts.approval = approvalOf(claim);
		const result = plan(claim);
		const [send] = sendsOf(result);
		expect(result.effects).toHaveLength(1);
		expect(send?.payload).toEqual(refPayload(claim));
		expect(send?.payload_hash).toBe(
			(claim.facts.approval as Obj).payload_sha256,
		);
		expect(send?.payload_hash).toBe(refSha(send?.payload as Json));
		expect(send?.approval_id).toBe("approval-1");
		expect(send?.payload.template_version).toBe("tv-1");
		expect(send?.payload.sender).toBe("Example Renovations");
	});

	/* Kills M3 and M4: the engine's own (FNV-1a) check passes in every one of these. */
	it.each([
		["is missing", undefined],
		["is null", null],
		["is empty", ""],
		["is a number", 5],
		["is the engine's FNV-1a hash", "fnv"],
		["is in upper case", "upper"],
		["has a space after it", "space"],
		["is only a prefix", "prefix"],
		["is the hash of another payload", "other"],
		["is a list holding the hash", "list"],
	] as const)(
		"an approval whose SHA-256 %s is no approval of this payload: payload_hash_mismatch",
		(_, kind) => {
			const claim = claimFor(id);
			const approval = approvalOf(claim) as Record<string, unknown>;
			const right = String(approval.payload_sha256);
			const other = structuredClone(refPayload(claim));
			other.sender = "Another Business";
			const wrong: Record<string, unknown> = {
				fnv: approval.payload_hash,
				upper: right.toUpperCase(),
				space: `${right} `,
				prefix: right.slice(0, 16),
				other: refSha(other),
				list: [right],
			};
			if (kind === undefined) delete approval.payload_sha256;
			else if (kind === null || kind === "" || kind === 5)
				approval.payload_sha256 = kind;
			else approval.payload_sha256 = wrong[kind];
			(claim.facts as unknown as Record<string, unknown>).approval = approval;
			/* The engine alone would send. */
			expect(referenceDecision(claim).outcome).toBe("send");
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "payload_hash_mismatch" },
			]);
		},
	);

	it.each([
		[
			"a fact of the message",
			(c: ClaimObj) => {
				at(c.facts.candidate, "message").facts = { first_name: "Sam" };
			},
		],
		[
			"the template version",
			(c: ClaimObj) => {
				at(c.facts.candidate, "message").template_version = "tv-2";
			},
		],
		[
			"the sender",
			(c: ClaimObj) => {
				c.facts.business.name = "Another Business";
			},
		],
		[
			"a field added to the message",
			(c: ClaimObj) => {
				at(c.facts.candidate, "message").footer = "Reply STOP to stop";
			},
		],
	] as const)(
		"a change to %s after the approval sends nothing: a new approval is asked for",
		(_, change) => {
			const claim = claimFor(id);
			claim.facts.approval = approvalOf(claim);
			expect(sendsOf(plan(claim))).toHaveLength(1);
			change(claim);
			const result = plan(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toHaveLength(1);
			expect(dispositions(result)[0]).toMatchObject({
				kind: "await_approval",
				payload_sha256: refSha(refPayload(claim)),
			});
		},
	);

	it("an approval for another address or another row's key sends nothing", () => {
		const moved = claimFor(id);
		moved.facts.approval = approvalOf(moved);
		at(moved.facts.candidate, "contact").address = PHONE_B;
		moved.row.address = PHONE_B;
		for (const record of moved.facts.consents as Obj[])
			record.address = PHONE_B;
		expect(sendsOf(plan(moved))).toEqual([]);

		const otherKey = claimFor(id);
		otherKey.facts.approval = approvalOf(otherKey, {
			idempotency_key: "fu1:00000000000000cc",
		});
		expect(sendsOf(plan(otherKey))).toEqual([]);
	});
});

/*
 * Ruling B: the planner is handed its hasher. Kills M6, M7 and M8.
 */
describe("E-27, ruling B: the planner hashes with the hasher it is handed, and only the canonical payload", () => {
	const other: ClaimPlannerDeps = { hash: otherHasher };

	it("another hasher than SHA-256 gives another hash for the same payload", () => {
		const claim = claimFor(PLAIN);
		const [send] = sendsOf(planOf(planClaim, claim, other));
		expect(send?.payload).toEqual(refPayload(claim));
		expect(send?.payload_hash).toBe(
			otherHasher(canonicalJson(refPayload(claim))),
		);
		expect(send?.payload_hash).not.toBe(refSha(refPayload(claim)));
	});

	it.each([TIER4, TIER4_B])(
		"%s: a planner handed another hasher than the approval was made with sends nothing",
		(id) => {
			const claim = claimFor(id);
			claim.facts.approval = approvalOf(claim);
			/* The approval is good: under the hasher it was made with, the message goes. */
			expect(sendsOf(plan(claim))).toHaveLength(1);
			expect(referenceDecision(claim).outcome).toBe("send");
			const result = planOf(planClaim, claim, other);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "payload_hash_mismatch" },
			]);
		},
	);

	it.each([TIER4, TIER4_B])(
		"%s: an approval made with the other hasher is good only under that hasher",
		(id) => {
			const claim = claimFor(id);
			claim.facts.approval = approvalOf(claim, {
				payload_sha256: otherHasher(canonicalJson(refPayload(claim))),
			});
			const [send] = sendsOf(planOf(planClaim, claim, other));
			expect(send?.payload_hash).toBe(
				otherHasher(canonicalJson(refPayload(claim))),
			);
			expect(dispositions(plan(claim))).toEqual([
				{ kind: "skip", reason: "payload_hash_mismatch" },
			]);
		},
	);

	it("while no approval stands, the hash asked for is the handed hasher's", () => {
		const claim = claimFor(TIER4);
		const [only] = dispositions(planOf(planClaim, claim, other));
		expect(only).toMatchObject({
			kind: "await_approval",
			payload_sha256: otherHasher(canonicalJson(refPayload(claim))),
		});
	});

	function spied(claim: ClaimObj): { result: ClaimPlan; calls: unknown[] } {
		const spy = spyHasher();
		const result = planOf(planClaim, claim, spy.deps);
		return { result, calls: spy.calls };
	}

	it.each([
		[PLAIN, "sms"],
		["review_after_completion", "email"],
		["owner_alert", "sms"],
	] as const)(
		"%s: a send calls the hasher on the canonical form of the payload it returns, and nothing else",
		(id, channel) => {
			const claim = claimFor(id, { channel });
			at(claim.facts.candidate, "message").facts = { first_name: "Pat" };
			if (id === PLAIN) {
				at(claim.facts.candidate, "contact").address = "+1 (202) 555-0123";
				claim.row.address = "+1 (202) 555-0123";
			}
			const { result, calls } = spied(claim);
			const [send] = sendsOf(result);
			expect(send).toBeDefined();
			expect(calls.length).toBeGreaterThanOrEqual(1);
			for (const call of calls)
				expect(call).toBe(canonicalJson(send?.payload as unknown as Json));
		},
	);

	it("tier 4: asking for an approval, sending, and refusing a wrong approval all hash the canonical payload only", () => {
		const asking = claimFor(TIER4);
		const canonical = canonicalJson(refPayload(asking));
		const first = spied(asking);
		expect(dispositions(first.result)[0]?.kind).toBe("await_approval");
		expect(first.calls.length).toBeGreaterThanOrEqual(1);

		const approved = claimFor(TIER4);
		approved.facts.approval = approvalOf(approved);
		const second = spied(approved);
		expect(sendsOf(second.result)).toHaveLength(1);
		expect(second.calls.length).toBeGreaterThanOrEqual(1);

		const wrong = claimFor(TIER4);
		wrong.facts.approval = approvalOf(wrong, {
			payload_sha256: "0".repeat(64),
		});
		const third = spied(wrong);
		expect(dispositions(third.result)).toEqual([
			{ kind: "skip", reason: "payload_hash_mismatch" },
		]);
		expect(third.calls.length).toBeGreaterThanOrEqual(1);

		for (const call of [...first.calls, ...second.calls, ...third.calls])
			expect(call).toBe(canonical);
	});

	it("where nothing is to be sent, the hasher is not called at all", () => {
		const off = claimFor(PLAIN);
		off.facts.switches = {};
		const night = atInstant(claimFor(PLAIN), NIGHT);
		const stopped = claimFor(PLAIN);
		stopped.facts.events.push({
			kind: "stop_keyword",
			at: "2026-11-16T10:00:00.000Z",
			address: PHONE_A,
		});
		const dead = claimFor(PLAIN);
		dead.row.attempts = 99;
		const moved = claimFor(PLAIN);
		moved.row.address = PHONE_B;
		for (const claim of [off, night, stopped, dead, moved]) {
			const { result, calls } = spied(claim);
			expect(sendsOf(result)).toEqual([]);
			expect(calls).toEqual([]);
		}
		for (const input of [undefined, null, 7, {}, { row: {} }]) {
			const spy = spyHasher();
			expect(sendsOf(planClaim(input, spy.deps))).toEqual([]);
			expect(spy.calls).toEqual([]);
		}
	});

	const BROKEN: ReadonlyArray<readonly [string, ClaimHasher]> = [
		[
			"throws",
			() => {
				throw new Error("no hash today");
			},
		],
		["answers nothing", () => undefined as unknown as string],
		["answers a number", () => 7 as unknown as string],
		["answers an empty text", () => ""],
		["answers a short hash", (c) => refHasher(c).slice(0, 16)],
		["answers upper case", (c) => refHasher(c).toUpperCase()],
		["answers the hash with a space after it", (c) => `${refHasher(c)} `],
		["answers the canonical text itself", (c) => c],
		["answers a promise", (c) => Promise.resolve(refHasher(c)) as never],
	];

	/*
	 * Rewritten for ruling 4 of review round 2 (C12): a broken hasher was the terminal
	 * skip hash_unavailable (with owner_alert_skipped for the alert); it is now the fault
	 * hash_unavailable, retried, with the urgent task owner_alert_failed for the alert.
	 */
	it.each(BROKEN)(
		"a hasher that %s sends nothing: the fault hash_unavailable, and planClaim does not throw",
		(_, hash) => {
			for (const id of [PLAIN, "owner_alert", TIER4]) {
				const claim = claimFor(id);
				if (id === TIER4) claim.facts.approval = approvalOf(claim);
				let result: ClaimPlan | undefined;
				expect(() => {
					result = planOf(planClaim, claim, { hash });
				}).not.toThrow();
				if (result === undefined) throw new Error("no plan");
				expect(sendsOf(result)).toEqual([]);
				expect(dispositions(result)).toEqual([
					{ kind: "failed", fault: "hash_unavailable" },
				]);
				/* The owner alert that is not sent is the owner's urgent task, on the first fault. */
				expect(ownerTasksOf(result)).toHaveLength(id === "owner_alert" ? 1 : 0);
				if (id === "owner_alert")
					expect(ownerTasksOf(result)[0]).toMatchObject({
						urgency: "urgent",
						reason: "owner_alert_failed",
						detail: "hash_unavailable",
					});
			}
			/* No approval can be asked for without the hash it must record. */
			const asking = planOf(planClaim, claimFor(TIER4), { hash });
			expect(dispositions(asking)).toEqual([
				{ kind: "failed", fault: "hash_unavailable" },
			]);
		},
	);

	it.each([
		["missing", undefined],
		["null", null],
		["an empty object", {}],
		["a hasher that is not a function", { hash: "sha256" }],
		["the hasher itself", refHasher],
		[
			"an unreadable object",
			Object.defineProperty({}, "hash", {
				get() {
					throw new Error("unreadable");
				},
			}),
		],
	] as const)(
		/* Rewritten for ruling 4 of review round 2 (C12): the skip became the fault. */
		"dependencies that are %s send nothing (the fault hash_unavailable), and planClaim does not throw",
		(_, deps) => {
			for (const id of [PLAIN, "owner_alert"]) {
				let result: ClaimPlan | undefined;
				expect(() => {
					result = planClaim(claimFor(id), deps as unknown as ClaimPlannerDeps);
				}).not.toThrow();
				if (result === undefined) throw new Error("no plan");
				expect(sendsOf(result)).toEqual([]);
				expect(dispositions(result)).toEqual([
					{ kind: "failed", fault: "hash_unavailable" },
				]);
			}
		},
	);

	it("a hasher that answers differently each time never sends a hash that is not the payload's under it", () => {
		let n = 0;
		const flaky: ClaimHasher = (c) =>
			n++ % 2 === 0 ? refHasher(c) : otherHasher(c);
		const claim = claimFor(TIER4);
		claim.facts.approval = approvalOf(claim);
		for (let i = 0; i < 4; i++) {
			const result = planOf(planClaim, claim, { hash: flaky });
			const [send] = sendsOf(result);
			if (send !== undefined)
				expect(send.payload_hash).toBe(
					(claim.facts.approval as Obj).payload_sha256,
				);
			else expect(dispositions(result)[0]?.kind).toBe("skip");
		}
	});
});
