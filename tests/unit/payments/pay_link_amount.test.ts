import { describe, expect, test } from "vitest";
import {
	judgeOnlinePayment,
	payLinkAmount,
} from "../../../src/domain/pricing/index.js";

// FL-370: how much a pay link asks for is decided in pricing, in integer minor units.
describe("payLinkAmount", () => {
	const issued = {
		state: "issued",
		currency: "CAD",
		total_minor: 250_001,
		paid_minor: 0,
	};

	test("asks for all that is still owed, in the invoice's currency", () => {
		expect(payLinkAmount(issued)).toEqual({
			ok: true,
			amount: { minor: 250_001, currency: "CAD" },
		});
		expect(
			payLinkAmount({ ...issued, state: "part_paid", paid_minor: 50_001 }),
		).toEqual({ ok: true, amount: { minor: 200_000, currency: "CAD" } });
	});

	test("refuses an invoice that is not owed", () => {
		for (const state of ["draft", "awaiting_release", "paid", "void", ""])
			expect(payLinkAmount({ ...issued, state })).toEqual({
				ok: false,
				reason: "not_owed",
			});
		expect(payLinkAmount({ ...issued, paid_minor: 250_001 })).toEqual({
			ok: false,
			reason: "nothing_due",
		});
	});

	test("refuses a currency the ledger does not keep in hundredths, and numbers that are not money", () => {
		for (const currency of ["JPY", "KWD", "XYZ", "cad", ""])
			expect(payLinkAmount({ ...issued, currency })).toEqual({
				ok: false,
				reason: "unsupported_currency",
			});
		for (const total_minor of [1.5, -1, Number.NaN, 2 ** 40])
			expect(payLinkAmount({ ...issued, total_minor })).toEqual({
				ok: false,
				reason: "not_money",
			});
	});
});

describe("judgeOnlinePayment", () => {
	const invoice = {
		state: "issued",
		currency: "CAD",
		total_minor: 100_000,
		paid_minor: 0,
	};
	const link = { minor: 100_000, currency: "CAD" };

	test("applies exactly what the link asked for (the provider writes the currency in lower case)", () => {
		expect(
			judgeOnlinePayment({
				link,
				reported: { minor: 100_000, currency: "cad" },
				invoice,
			}),
		).toEqual({ apply: true, amount: link });
	});

	test("another amount or currency is never applied", () => {
		for (const reported of [
			{ minor: 99_999, currency: "CAD" },
			{ minor: 100_001, currency: "CAD" },
			{ minor: 100_000, currency: "USD" },
			{ minor: 0, currency: "CAD" },
			{ minor: 1000.5, currency: "CAD" },
		])
			expect(judgeOnlinePayment({ link, reported, invoice })).toEqual({
				apply: false,
				reason: "amount_differs",
			});
	});

	test("an invoice paid another way since, or void, is not paid twice", () => {
		expect(
			judgeOnlinePayment({
				link,
				reported: link,
				invoice: { ...invoice, state: "paid", paid_minor: 100_000 },
			}),
		).toEqual({ apply: false, reason: "not_owed" });
		expect(
			judgeOnlinePayment({
				link,
				reported: link,
				invoice: { ...invoice, state: "void" },
			}),
		).toEqual({ apply: false, reason: "not_owed" });
		expect(
			judgeOnlinePayment({
				link,
				reported: link,
				invoice: { ...invoice, state: "part_paid", paid_minor: 1 },
			}),
		).toEqual({ apply: false, reason: "more_than_owed" });
	});
});

// FL-415: money that comes in on a disputed invoice waits for the owner.
test("judgeOnlinePayment: a disputed invoice takes nothing", () => {
	expect(
		judgeOnlinePayment({
			link: { minor: 100_000, currency: "CAD" },
			reported: { minor: 100_000, currency: "CAD" },
			invoice: {
				state: "issued",
				currency: "CAD",
				total_minor: 100_000,
				paid_minor: 0,
			},
			disputed: true,
		}),
	).toEqual({ apply: false, reason: "invoice_disputed" });
});
