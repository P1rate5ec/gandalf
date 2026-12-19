// The 2026-12-13 alignment with the computer's fixes (contract v1 as built 17-19, v2 updates) and
// the review's app findings (m2, m5, n4, n5).

import { createHash } from "node:crypto";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import { ApiError } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { Approval } from "../api/types";
import { decide, holdsCard } from "../lib/approve";
import { groupsFor, servedVersions, speaksCore } from "../lib/moreMenu";
import { REFUSAL_WORDS } from "../lib/refusals";
import { memoryKit } from "../offline/kit";
import ApproveScreen from "../screens/ApproveScreen";
import { stopWords } from "../screens/AskScreen";
import MoreScreen from "../screens/MoreScreen";
import SettingsScreen from "../screens/SettingsScreen";
import { SessionProvider, UNPAIR_NOT_TOLD, useSession } from "../session/SessionContext";
import { PAIRING, renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const ok = async () => ({ ok: true as const });

function Status() {
	const s = useSession();
	return (
		<>
			<Text testID="status">{s.status}</Text>
			<Text testID="note">{s.unpairNote ?? ""}</Text>
		</>
	);
}

describe("the hash rule (v1 as built 17)", () => {
	const card = "Pay deposit with card 4242 4242 4242 4242";
	const a: Approval = {
		id: "assistant:x",
		kind: "assistant",
		title: "Pay?",
		summary: "s",
		payload: card,
		payload_sha256: sha(card),
		expires_at: null,
		needs_face_id: true,
	};

	it("blocks approve when the shown words hold a card number, and declines with the shown hash", async () => {
		expect(holdsCard(a)).toBe(true);
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "answerApproval").mockResolvedValue({ outcome: "declined" });
		expect(await decide(api, a, "approve", ok)).toMatchObject({ done: false, why: "card_number" });
		expect(spy).not.toHaveBeenCalled();
		expect(await decide(api, a, "decline", ok)).toEqual({ done: true, outcome: "declined" });
		expect(spy).toHaveBeenCalledWith("assistant:x", "decline", sha(card));
	});

	it("an uppercase hash from the computer is not the shown hash's spelling: the phone sends its own lowercase digest", async () => {
		const p = "Hello";
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "answerApproval").mockResolvedValue({ outcome: "approved" });
		await decide(api, { ...a, payload: p, payload_sha256: sha(p).toUpperCase() }, "approve", ok);
		expect(spy).toHaveBeenCalledWith("assistant:x", "approve", sha(p));
	});

	it("turns the refusal `refused` into plain words", async () => {
		const p = "Hello";
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "answerApproval").mockRejectedValue(new ApiError("server", "refused", "x", 409));
		expect(await decide(api, { ...a, payload: p, payload_sha256: sha(p) }, "approve", ok)).toEqual({
			done: false,
			why: "refused",
			refusal: "refused",
			message: REFUSAL_WORDS.refused,
		});
	});

	it("the Approve screen disables approve on a card number and still lets you decline", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "approvals").mockResolvedValue({ approvals: [a] });
		const spy = jest.spyOn(api, "answerApproval");
		await renderScreen(<ApproveScreen confirm={ok} />, api);
		expect(await screen.findByTestId("approval-card-assistant:x")).toHaveTextContent(/card number/);
		await fireEvent.press(screen.getByTestId("approve-assistant:x"));
		expect(spy).not.toHaveBeenCalled();
		spy.mockResolvedValue({ outcome: "declined" });
		await fireEvent.press(screen.getByTestId("decline-assistant:x"));
		await waitFor(() => expect(spy).toHaveBeenCalledWith("assistant:x", "decline", sha(card)));
	});
});

describe("/healthz versions (v1 as built 18)", () => {
	it("reads `versions`, and falls back to `version` alone", () => {
		expect(servedVersions({ ok: true, version: 2, versions: [1, 2] } as never)).toEqual([1, 2]);
		expect(servedVersions({ version: 1 })).toEqual([1]);
		expect(servedVersions({ versions: ["x"] })).toBeNull();
		expect(servedVersions(null)).toBeNull();
	});

	it("lists a place only when its version is served", () => {
		const keys = (vs: number[] | null) => groupsFor(vs).flatMap((g) => g.places.map((p) => p.key));
		expect(keys([1, 2])).toContain("calls");
		expect(keys([1])).not.toContain("calls");
		expect(keys([1])).toContain("jobs");
		expect(keys(null)).toContain("calls");
		expect(speaksCore([2])).toBe(false);
		expect(speaksCore(null)).toBe(true);
	});

	it("More says so when the computer doesn't serve v1", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "healthz").mockResolvedValue({ ok: true, version: 3, versions: [3] });
		await renderScreen(<MoreScreen />, api);
		expect(await screen.findByTestId("more-versions")).toHaveTextContent(/version 3/);
	});

	it("More hides v2 places on a computer that says only version 1", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "healthz").mockResolvedValue({ ok: true, version: 1 });
		await renderScreen(<MoreScreen />, api);
		await waitFor(() => expect(screen.queryByTestId("more-calls")).toBeNull());
		expect(screen.getByTestId("more-jobs")).toBeTruthy();
	});
});

describe("stop everything counts (review m4)", () => {
	it.each([
		[{ stopped: true }, "Gandalf has let go of the computer and asked every running task to end."],
		[{ stopped: true, stopped_here: 2, pending_elsewhere: 1 }, "2 stopped, 1 will stop shortly. Gandalf has let go of the computer."],
		[{ stopped: 3 }, "3 stopped. Gandalf has let go of the computer."],
		[{ stopped: true, stopped_here: 0, pending_elsewhere: 0 }, "Nothing was running. Gandalf has let go of the computer."],
		[{ stopped: true, pending_elsewhere: 2 }, "Gandalf has let go of the computer. 2 running tasks will stop shortly."],
	])("%j", (r, words) => {
		expect(stopWords(r)).toBe(words);
	});
});

describe("Settings > Unpair revokes on the computer first (review n4)", () => {
	async function renderSettings(api: MockGandalf) {
		await renderScreen(
			<>
				<Status />
				<SettingsScreen />
			</>,
			api,
		);
		await fireEvent.press(await screen.findByTestId("unpair"));
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
	}

	it("calls POST /unpair, then forgets the pairing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "unpairSelf");
		await renderSettings(api);
		await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unpaired"));
		expect(spy).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("note")).toHaveTextContent("");
	});

	it("forgets anyway when the computer can't be told, and says to run pnpm phone:unpair", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "unpairSelf").mockRejectedValue(new ApiError("offline", "offline", "x", null));
		await renderSettings(api);
		await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unpaired"));
		expect(screen.getByTestId("note")).toHaveTextContent(UNPAIR_NOT_TOLD);
		expect(UNPAIR_NOT_TOLD).toMatch(/pnpm phone:unpair/);
	});

	it("FL-334: still shows unpaired when clearing the offline store fails", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const kit = memoryKit();
		kit.clear = jest.fn().mockRejectedValue(new Error("disk said no"));
		await renderScreen(
			<>
				<Status />
				<SettingsScreen />
			</>,
			api,
			kit,
		);
		await fireEvent.press(await screen.findByTestId("unpair"));
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unpaired"));
		expect(kit.clear).toHaveBeenCalled();
	});

	it("an already revoked token (401 unpaired) needs no note", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "unpairSelf").mockRejectedValue(new ApiError("unpaired", "unpaired", "x", 401));
		await renderSettings(api);
		await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unpaired"));
		expect(screen.getByTestId("note")).toHaveTextContent("");
	});

	it("shows 'not known' wording when the computer can't tell whether sending is on (review m3)", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const me = await api.me();
		jest.spyOn(api, "me").mockResolvedValue({ ...me, simulation: true, sending: "not_known" });
		await renderScreen(<SettingsScreen />, api);
		expect(await screen.findByText(/can't tell right now whether sending is on/)).toBeTruthy();
	});
});

describe("a 401 that isn't `unpaired` keeps the pairing (review n5)", () => {
	it("stays paired", async () => {
		const realFetch = global.fetch;
		global.fetch = (async () => new Response("Proxy says no", { status: 401 })) as typeof fetch;
		try {
			await render(
				<SessionProvider initialPairing={PAIRING} mock={false}>
					<Status />
				</SessionProvider>,
			);
			await new Promise((r) => setTimeout(r, 50));
			expect(screen.getByTestId("status")).toHaveTextContent("paired");
			expect(screen.getByTestId("status")).not.toHaveTextContent("unpaired");
		} finally {
			global.fetch = realFetch;
		}
	});
});

describe("pairing name (review m5)", () => {
	it("the session sends at most 60 characters", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "pair");
		let pair: ((u: string, c: string, n: string) => Promise<void>) | null = null;
		function Grab() {
			pair = useSession().pair;
			return null;
		}
		await render(
			<SessionProvider api={api} initialPairing={null} mock={false}>
				<Grab />
			</SessionProvider>,
		);
		await pair!("https://office.ts.net", "ABCD2345", "x".repeat(80));
		expect(spy).toHaveBeenCalledWith("ABCD2345", "x".repeat(60));
	});
});

describe("events (v1 as built 7)", () => {
	it("starts without `after` (the newest id), then polls from each last_id, including a lower one", async () => {
		const { AppState } = jest.requireActual("react-native");
		Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
		const { LiveProvider } = jest.requireActual("../session/LiveContext");
		const api = new MockGandalf({ delayMs: 0 });
		const answers = [
			{ events: [], last_id: 40 },
			{ events: [{ id: 41, kind: "changed", speak: "x" }], last_id: 41 },
			{ events: [], last_id: 7 },
			{ events: [], last_id: 7 },
		];
		const spy = jest.spyOn(api, "events").mockImplementation(async () => answers.shift() ?? { events: [], last_id: 7 });
		await render(
			<SessionProvider api={api} initialPairing={PAIRING} mock={false}>
				<LiveProvider pollMs={15}>
					<Text>x</Text>
				</LiveProvider>
			</SessionProvider>,
		);
		await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThanOrEqual(4));
		expect(spy.mock.calls.slice(0, 4).map((c) => c[0])).toEqual([undefined, 40, 41, 7]);
	});
});
