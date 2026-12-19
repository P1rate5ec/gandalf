// D-172: the pieces that keep a poll tick cheap: structural sharing of answers read again, the live
// beat that does not render every reader, and the list settings.
import { act, render } from "@testing-library/react-native";
import { AppState as RNAppState, Text } from "react-native";
import { MockGandalf } from "../api/mock";
import { bulkJobs, withManyRows } from "../api/mockBulk";
import { shareEqual } from "../lib/share";
import { LiveProvider, useLive, useLiveTick, useOnLiveTick } from "../session/LiveContext";
import { SessionProvider } from "../session/SessionContext";
import { LIST_TUNING } from "../ui/listPerf";
import { PAIRING } from "./helpers";

describe("shareEqual", () => {
	it("never matches a number id to a string id, or an id to a contact_id of the same value", () => {
		const prev = [
			{ id: 1, n: "a" },
			{ contact_id: "2", n: "b" },
		];
		const next = [
			{ id: "1", n: "a" },
			{ id: "2", n: "b" },
		];
		const out = shareEqual(prev, next);
		expect(out).toEqual(next);
		expect(out[0]).not.toBe(prev[0]);
		expect(out[1]).not.toBe(prev[1]);
		// The same id of the same kind still keeps its object.
		const again = shareEqual(out, [
			{ id: "1", n: "a" },
			{ id: "2", n: "b" },
		]);
		expect(again).toBe(out);
	});

	it("gives back the old value itself when nothing changed", () => {
		const prev = {
			jobs: [
				{ id: "a", v: { minor: 1, currency: "CAD" } },
				{ id: "b", v: null },
			],
			n: 2,
		};
		const next = JSON.parse(JSON.stringify(prev));
		expect(shareEqual(prev, next)).toBe(prev);
	});

	it("keeps unchanged rows and replaces only the changed one", () => {
		const prev = {
			jobs: [
				{ id: "a", t: "x" },
				{ id: "b", t: "y" },
				{ id: "c", t: "z" },
			],
		};
		const next = {
			jobs: [
				{ id: "a", t: "x" },
				{ id: "b", t: "Y" },
				{ id: "c", t: "z" },
			],
		};
		const out = shareEqual(prev, next);
		expect(out).not.toBe(prev);
		expect(out).toEqual(next);
		expect(out.jobs[0]).toBe(prev.jobs[0]);
		expect(out.jobs[1]).not.toBe(prev.jobs[1]);
		expect(out.jobs[2]).toBe(prev.jobs[2]);
	});

	it("matches rows by id when a new one arrives at the top", () => {
		const prev = [{ id: "b" }, { id: "c" }];
		const next = [{ id: "a" }, { id: "b" }, { id: "c" }];
		const out = shareEqual(prev, next);
		expect(out).toEqual(next);
		expect(out[1]).toBe(prev[0]);
		expect(out[2]).toBe(prev[1]);
	});

	it("notices removed keys, added keys, nulls and different types", () => {
		expect(shareEqual({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 });
		expect(shareEqual({ a: 1 }, { a: 1, b: undefined })).toEqual({ a: 1, b: undefined });
		expect(shareEqual({ a: null }, { a: 0 })).toEqual({ a: 0 });
		expect(shareEqual([1, 2], { 0: 1, 1: 2 })).toEqual({ 0: 1, 1: 2 });
		expect(shareEqual(null, { a: 1 })).toEqual({ a: 1 });
		const d = new Date(0);
		expect(shareEqual(new Date(0), d)).toBe(d);
	});
});

describe("the live beat", () => {
	it("tells subscribers about new events without rendering every useLive() reader", async () => {
		const AppState = RNAppState as unknown as { currentState: unknown };
		const prevState = AppState.currentState;
		AppState.currentState = "active";
		try {
			const mock = new MockGandalf({ delayMs: 0 });
			let liveRenders = 0;
			let tickSeen = 0;
			let heard = 0;
			function Reader() {
				useLive();
				liveRenders += 1;
				return null;
			}
			function TickReader() {
				tickSeen = useLiveTick();
				return <Text>{String(tickSeen)}</Text>;
			}
			function Listener() {
				useOnLiveTick(() => {
					heard += 1;
				});
				return null;
			}
			await render(
				<SessionProvider api={mock} initialPairing={PAIRING} mock={false}>
					<LiveProvider pollMs={30}>
						<Reader />
						<TickReader />
						<Listener />
					</LiveProvider>
				</SessionProvider>,
			);
			await act(async () => new Promise((r) => setTimeout(r, 120)));
			const before = liveRenders;
			(mock as unknown as { state: { lastEvent: number } }).state.lastEvent += 1;
			await act(async () => new Promise((r) => setTimeout(r, 120)));
			expect(heard).toBe(1);
			expect(tickSeen).toBe(1);
			// The approvals count was re-read and did not change: the reader was not rendered again.
			expect(liveRenders).toBe(before);
		} finally {
			AppState.currentState = prevState;
		}
	});
});

describe("the long lists", () => {
	it("keep few screens of rows and small batches; detach rows off screen only on Android", () => {
		expect(LIST_TUNING.windowSize).toBeLessThanOrEqual(11);
		expect(LIST_TUNING.maxToRenderPerBatch).toBeLessThanOrEqual(10);
		expect(LIST_TUNING.initialNumToRender).toBeGreaterThanOrEqual(10);
		expect(LIST_TUNING.removeClippedSubviews).toBe(false); // the Jest preset is iOS
	});

	it("many-row practice lists are off unless asked, and the same on every read", async () => {
		const mock = new MockGandalf({ delayMs: 0, now: () => new Date("2026-12-14T15:00:00Z") });
		const plain = (await mock.jobs()).jobs.length;
		expect((await withManyRows(mock).jobs()).jobs).toHaveLength(plain);
		const many = withManyRows(mock, () => 300);
		const a = await many.jobs();
		expect(a.jobs).toHaveLength(plain + 300);
		expect(await many.jobs()).toEqual(a);
		expect(bulkJobs(2)).toEqual(bulkJobs(2));
		// A search or an older page is not padded.
		expect((await many.contacts("Priya")).contacts.every((c) => !c.id.startsWith("bulk_"))).toBe(true);
	});
});
