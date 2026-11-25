import { describe, expect, test } from "vitest";
import {
	CHANGE_ORDER_EDGES,
	canMove,
	ESTIMATE_EDGES,
	INVOICE_EDGES,
	invoiceStateFor,
	PURCHASE_REQUEST_EDGES,
	REVISABLE,
} from "../../../src/domain/office/machines.js";
import {
	CHANGE_ORDER_STATES,
	ESTIMATE_STATES,
	INVOICE_STATES,
	PURCHASE_REQUEST_STATES,
} from "../../../src/domain/office/vocabulary.js";

describe("the machines", () => {
	test.each([
		[ESTIMATE_EDGES, ESTIMATE_STATES],
		[CHANGE_ORDER_EDGES, CHANGE_ORDER_STATES],
		[INVOICE_EDGES, INVOICE_STATES],
		[PURCHASE_REQUEST_EDGES, PURCHASE_REQUEST_STATES],
	])("every state is listed, every edge leads to a state", (edges, states) => {
		expect(Object.keys(edges).sort()).toEqual([...states].sort());
		for (const to of Object.values(edges).flat())
			expect(states).toContain(to as never);
	});

	test("an estimate is approved before it is sent, and sent before it is accepted", () => {
		expect(canMove(ESTIMATE_EDGES, "draft", "approved")).toBe(true);
		expect(canMove(ESTIMATE_EDGES, "draft", "sent")).toBe(false);
		expect(canMove(ESTIMATE_EDGES, "approved", "accepted")).toBe(false);
		expect(canMove(ESTIMATE_EDGES, "sent", "accepted")).toBe(true);
		expect(canMove(ESTIMATE_EDGES, "accepted", "declined")).toBe(false);
		expect(REVISABLE).not.toContain("accepted");
	});

	test("an unapproved change order is never accepted; a paid invoice is never void", () => {
		expect(canMove(CHANGE_ORDER_EDGES, "draft", "accepted")).toBe(false);
		expect(canMove(CHANGE_ORDER_EDGES, "approved", "accepted")).toBe(true);
		expect(canMove(INVOICE_EDGES, "paid", "void")).toBe(false);
		expect(canMove(INVOICE_EDGES, "part_paid", "void")).toBe(false);
	});

	test("unknown words lead nowhere", () => {
		expect(canMove(ESTIMATE_EDGES, "constructor", "draft")).toBe(false);
		expect(canMove(ESTIMATE_EDGES, "draft", "toString")).toBe(false);
	});

	test("payments decide an invoice's state", () => {
		expect(invoiceStateFor(100, 0)).toBe("issued");
		expect(invoiceStateFor(100, 1)).toBe("part_paid");
		expect(invoiceStateFor(100, 100)).toBe("paid");
	});
});
