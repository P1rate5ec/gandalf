import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	estimates,
	outboundApprovals,
	outboundMessages,
	quoteSentEvents,
} from "../../../src/db/schema.js";
import { contentHash } from "../../../src/services/delivery/source_outbound.js";
import {
	DOCUMENT_KINDS,
	type DocumentShown,
	readCarried,
} from "../../../src/services/office/release.js";
import {
	approveOutboundMessage,
	changeWaitingWords,
	dropOutboundMessage,
	getWaitingMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import { must } from "../follow_ups/support.js";
import { checksumDatabase } from "../http/support.js";
import { customer, releaseAll, TAXED } from "../office/support.js";
import {
	documentRow,
	messageRow,
	plainDraft,
	touchDocument,
	waitingDocument,
} from "../office/waiting_documents.js";
import {
	auditRows,
	createTestDeps,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";

/*
 * F-04, Task 2: a yes (or a no) to a message covers the document it was shown with, in the version
 * it was shown in; and the owner may put other words in a message that carries none, after which
 * what was on the screen before is worth nothing.
 */

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
beforeEach(async () => {
	deps = await createTestDeps(TAXED);
	who = await customer(deps);
});
afterEach(async () => {
	await deps.close();
});

const CHANGED = { ok: false, error: { code: "changed" } };
const ANSWERS = [
	["yes", approveOutboundMessage],
	["no", dropOutboundMessage],
] as const;

async function shown(message_id: string) {
	const message = await getWaitingMessage(deps, message_id);
	if (message === undefined) throw new Error("it does not wait");
	const document = (await readCarried(deps, [message_id])).get(message_id);
	return {
		answer: {
			message_id,
			by: "owner",
			content_sha256: message.content_sha256,
		},
		document,
	};
}
const carried = async (message_id: string) => {
	const { answer, document } = await shown(message_id);
	if (document === undefined) throw new Error("it carries nothing");
	return { answer, document };
};
/** Only the four fields that bind; the rest of what was read is for the eye. */
const seenOf = ({ kind, id, version, updated_at_ms }: DocumentShown) => ({
	kind,
	id,
	version,
	updated_at_ms,
});

describe("what is read", () => {
	test("each kind: its number, its total, and its version where it has one", async () => {
		for (const kind of DOCUMENT_KINDS) {
			const { message_id, document_id } = await waitingDocument(
				deps,
				kind,
				who,
			);
			const row = await documentRow(deps, kind, document_id);
			expect((await readCarried(deps, [message_id])).get(message_id)).toEqual({
				kind,
				id: document_id,
				version: kind === "estimate" ? 1 : 0,
				updated_at_ms: row.updatedAt.getTime(),
				number: row.number,
				total_minor: kind === "purchase_request" ? null : row.totalMinor,
				currency: kind === "purchase_request" ? null : "CAD",
			});
		}
	});

	// Catches: the first message's document given to every message.
	test("many at once, each with its own; a message without one is not in it; none asked, none read", async () => {
		const estimate = await waitingDocument(deps, "estimate", who);
		const invoice = await waitingDocument(deps, "invoice", who);
		const plain = await plainDraft(deps, who.contact_id, "Hello");
		const found = await readCarried(deps, [
			invoice.message_id,
			plain,
			estimate.message_id,
			randomUUID(),
		]);
		expect([...found].map(([id, d]) => [id, d.kind, d.id]).sort()).toEqual(
			[
				[estimate.message_id, "estimate", estimate.document_id],
				[invoice.message_id, "invoice", invoice.document_id],
			].sort(),
		);
		expect((await readCarried(deps, [])).size).toBe(0);
		const before = await checksumDatabase(deps);
		await readCarried(deps, [estimate.message_id]);
		expect(await checksumDatabase(deps)).toEqual(before);
	});
});

describe("the document as it was shown is what may go", () => {
	/*
	 * Catches: the document not compared at all; compared by kind and id alone; a missing version
	 * taken as a wildcard; the total not bound (it moves updated_at); null taken for "not compared"
	 * (the form of a message shown without a document); and a no that takes back another document.
	 */
	test.each(
		DOCUMENT_KINDS.flatMap((kind) =>
			ANSWERS.map(([name, go]) => [kind, name, go] as const),
		),
	)(
		"%s, a %s: any difference is refused and writes nothing; the shown one works",
		async (kind, name, go) => {
			const { message_id, document_id } = await waitingDocument(
				deps,
				kind,
				who,
			);
			const { answer, document } = await carried(message_id);
			const seen = seenOf(document);
			const before = await checksumDatabase(deps);
			for (const other of [
				null,
				{ ...seen, version: seen.version + 1 },
				{ ...seen, updated_at_ms: seen.updated_at_ms + 1 },
				{ ...seen, updated_at_ms: seen.updated_at_ms - 1 },
				{ ...seen, kind: kind === "invoice" ? "estimate" : "invoice" } as const,
				{ ...seen, id: randomUUID() },
			])
				expect(await go(deps, { ...answer, document: other })).toEqual(CHANGED);
			expect(await checksumDatabase(deps)).toEqual(before);
			expect(
				await go(deps, { ...answer, document: seen }),
				"the one that was shown",
			).toMatchObject({ ok: true });
			const row = await documentRow(deps, kind, document_id);
			expect(row.state).not.toBe("awaiting_release");
			expect(await deps.db.select().from(outboundApprovals)).toHaveLength(
				name === "yes" ? 1 : 0,
			);
		},
	);

	// Between showing and answering. Catches: the document compared with what the form says, not
	// with what stands now; or read before the lock.
	test.each([
		["a new version", { version: 2 }],
		["touched", { updatedAt: new Date("2030-01-07T15:00:00.001Z") }],
		["another total", { totalMinor: 1, updatedAt: new Date("2030-01-09") }],
	])("the document meanwhile: %s", async (_name, set) => {
		const { message_id, document_id } = await waitingDocument(
			deps,
			"estimate",
			who,
		);
		const { answer, document } = await carried(message_id);
		await touchDocument(deps, "estimate", document_id, set);
		const before = await checksumDatabase(deps);
		for (const [, go] of ANSWERS)
			expect(await go(deps, { ...answer, document: seenOf(document) })).toEqual(
				CHANGED,
			);
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	test("shown without a document, it has one now; shown with one, it has none now", async () => {
		const plain = await plainDraft(deps, who.contact_id, "Hello");
		const bare = (await shown(plain)).answer;
		const { message_id, document_id } = await waitingDocument(
			deps,
			"estimate",
			who,
		);
		const { answer, document } = await carried(message_id);
		await touchDocument(deps, "estimate", document_id, { messageId: plain });
		const before = await checksumDatabase(deps);
		for (const [, go] of ANSWERS) {
			expect(await go(deps, { ...bare, document: null })).toEqual(CHANGED);
			expect(await go(deps, { ...answer, document: seenOf(document) })).toEqual(
				CHANGED,
			);
		}
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	// Catches: one check in place of the other.
	test("the words and the document are both compared", async () => {
		const { message_id } = await waitingDocument(deps, "estimate", who);
		const { answer, document } = await carried(message_id);
		const right = { ...answer, document: seenOf(document) };
		for (const set of [
			{ body: "Other words" },
			{ toAddress: "other@example.test" },
			{ channel: "sms" },
		]) {
			const old = await messageRow(deps, message_id);
			await deps.db
				.update(outboundMessages)
				.set(set)
				.where(eq(outboundMessages.id, message_id));
			const before = await checksumDatabase(deps);
			for (const [, go] of ANSWERS)
				expect(await go(deps, right), JSON.stringify(set)).toEqual(CHANGED);
			expect(await checksumDatabase(deps)).toEqual(before);
			await deps.db
				.update(outboundMessages)
				.set({
					body: old.body,
					toAddress: old.toAddress,
					channel: old.channel,
				})
				.where(eq(outboundMessages.id, message_id));
		}
		expect(await approveOutboundMessage(deps, right)).toMatchObject({
			ok: true,
		});
		expect(await deps.db.select().from(quoteSentEvents)).toHaveLength(1);
	});

	test("answered already, a changed document says so: one answer stands", async () => {
		const { message_id, document_id } = await waitingDocument(
			deps,
			"estimate",
			who,
		);
		const { answer, document } = await carried(message_id);
		const form = { ...answer, document: seenOf(document) };
		await must(approveOutboundMessage(deps, form));
		for (const [, go] of ANSWERS)
			expect(await go(deps, form)).toEqual({
				ok: false,
				error: { code: "not_waiting" },
			});
		expect(await documentRow(deps, "estimate", document_id)).toMatchObject({
			state: "sent",
		});
		expect(await deps.db.select().from(outboundApprovals)).toHaveLength(1);
		expect(await auditRows(deps.db, "outbound_message_dropped")).toEqual([]);
	});

	test("past its last day the shown estimate is refused, and nothing is written", async () => {
		const { message_id } = await waitingDocument(deps, "estimate", who);
		const { answer, document } = await carried(message_id);
		deps.clock.advance(40 * 86_400_000);
		const before = await checksumDatabase(deps);
		expect(
			await approveOutboundMessage(deps, {
				...answer,
				document: seenOf(document),
			}),
		).toMatchObject({ ok: false, error: { code: "document_refused" } });
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	// The assistant, `pnpm deliver --approve`, the scenarios.
	test("a caller that gives no document is served as before", async () => {
		await waitingDocument(deps, "estimate", who);
		await waitingDocument(deps, "invoice", who);
		await releaseAll(deps);
		expect(await listWaitingMessages(deps)).toEqual([]);
		expect(await deps.db.select().from(outboundApprovals)).toHaveLength(2);
	});
});

describe("Change", () => {
	const change = (
		message_id: string,
		content_sha256: string,
		body: string,
		by = "owner",
	) => changeWaitingWords(deps, { message_id, by, content_sha256, body });
	const hashOf = async (id: string) => contentHash(await messageRow(deps, id));

	// Catches: an old form that still works (the hash not compared or not of the words), words kept
	// untrimmed, a change that also answers, words in the audit.
	test("the new words wait; the old yes and the old no are refused as changed; the new one works", async () => {
		const id = await plainDraft(deps, who.contact_id, "Old words, quietly");
		const old = (await shown(id)).answer;
		expect(
			await change(id, old.content_sha256, "  New words, plainly \n"),
		).toEqual({ ok: true, value: { message_id: id } });
		const now = await getWaitingMessage(deps, id);
		expect(now?.body).toBe("New words, plainly");
		expect(now?.to).toBe("+14165550123");
		const before = await checksumDatabase(deps);
		for (const [, go] of ANSWERS)
			expect(await go(deps, { ...old, document: null })).toEqual(CHANGED);
		expect(await change(id, old.content_sha256, "Third words")).toEqual(
			CHANGED,
		);
		expect(await checksumDatabase(deps)).toEqual(before);
		const audit = await auditRows(deps.db, "outbound_message_changed");
		expect(audit).toHaveLength(1);
		expect(audit[0]).toMatchObject({
			actorType: "owner",
			entityType: "outbound_message",
			entityId: id,
			data: { channel: "sms", template: "owner_draft" },
		});
		for (const row of await deps.db.select().from(auditEvents))
			expect(JSON.stringify(row.data)).not.toMatch(/quietly|plainly|Third/);
		const sha = now?.content_sha256 ?? "";
		await must(
			approveOutboundMessage(deps, {
				...old,
				content_sha256: sha,
				document: null,
			}),
		);
		expect(await deps.db.select().from(outboundApprovals)).toMatchObject([
			{ messageId: id, contentSha256: sha, approvedBy: "owner" },
		]);
	});

	test("the same words, as they are or with space around them: nothing is written", async () => {
		const id = await plainDraft(deps, who.contact_id, "Same words");
		const sha = await hashOf(id);
		const before = await checksumDatabase(deps);
		for (const body of ["Same words", "  Same words\n"])
			expect(await change(id, sha, body)).toEqual({
				ok: true,
				value: { message_id: id },
			});
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	test.each([
		["none", ""],
		["only space", " \n\t "],
		["4,001 characters", "x".repeat(4001)],
		["a card number", `Pay with ${TEST_CARD}`],
		["a card number in one run", `Pay ${TEST_CARD.replaceAll(" ", "")} now`],
		["a NUL", "New\u0000words"],
		["a NUL alone", "\u0000"],
		["a bell", "New\u0007words"],
		["an escape", "New\u001b[31mwords"],
		["a tab", "New\twords"],
		["a delete", "New\u007fwords"],
		["a C1 control", "New\u009bwords"],
	])(
		"words that cannot be used (%s): refused, and the old ones stay",
		async (_name, body) => {
			const id = await plainDraft(deps, who.contact_id, "Old words");
			const before = await checksumDatabase(deps);
			expect(await change(id, await hashOf(id), body)).toEqual({
				ok: false,
				error: { code: "bad_words" },
			});
			expect(await checksumDatabase(deps)).toEqual(before);
		},
	);

	test("4,000 characters, markup and line breaks are kept as they are", async () => {
		const id = await plainDraft(deps, who.contact_id, "Old words");
		for (const body of [
			"y".repeat(4000),
			"<script>alert(1)</script> & 'x'",
			"One\nTwo\n\nThree",
		]) {
			await must(change(id, await hashOf(id), body));
			expect((await messageRow(deps, id)).body).toBe(body);
		}
	});

	// Catches: words changed under a document that says something else.
	test("never on a message with a document, of any kind", async () => {
		for (const kind of DOCUMENT_KINDS) {
			const { message_id } = await waitingDocument(deps, kind, who);
			const sha = await hashOf(message_id);
			const before = await checksumDatabase(deps);
			expect(await change(message_id, sha, "Cheaper words")).toEqual({
				ok: false,
				error: { code: "has_document" },
			});
			expect(await checksumDatabase(deps)).toEqual(before);
		}
	});

	// Catches: words changed under a yes that was given to others.
	test("not on one that is answered, not there, or not the one that was shown; not without a name", async () => {
		const yes = await plainDraft(deps, who.contact_id, "Yes to this");
		const no = await plainDraft(deps, who.contact_id, "No to this");
		const open = await plainDraft(deps, who.contact_id, "Still open");
		await must(approveOutboundMessage(deps, (await shown(yes)).answer));
		await must(dropOutboundMessage(deps, (await shown(no)).answer));
		const before = await checksumDatabase(deps);
		const sha = await hashOf(open);
		for (const id of [yes, no])
			expect(await change(id, await hashOf(id), "Other words")).toEqual({
				ok: false,
				error: { code: "not_waiting" },
			});
		for (const id of [randomUUID(), "not-an-id", ""])
			expect(await change(id, sha, "Other words")).toEqual({
				ok: false,
				error: { code: "not_found" },
			});
		for (const wrong of ["", "0".repeat(64), sha.toUpperCase()])
			expect(await change(open, wrong, "Other words")).toEqual(CHANGED);
		// The same words under a wrong hash are not "no change".
		expect(await change(open, "0".repeat(64), "Still open")).toEqual(CHANGED);
		expect(await change(open, sha, "Other words", "  ")).toEqual({
			ok: false,
			error: { code: "no_name" },
		});
		expect(await checksumDatabase(deps)).toEqual(before);
	});

	test("one message's change leaves every other as it was", async () => {
		const one = await plainDraft(deps, who.contact_id, "Same text");
		const two = await plainDraft(deps, who.contact_id, "Same text");
		await must(change(one, await hashOf(one), "Other text"));
		expect((await messageRow(deps, two)).body).toBe("Same text");
		expect(await deps.db.select().from(estimates)).toEqual([]);
	});
});
