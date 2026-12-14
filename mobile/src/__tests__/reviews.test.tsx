import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { hrefFor } from "../lib/links";
import { pushHref } from "../lib/push";
import { groupsFor } from "../lib/moreMenu";
import { sha256Hex } from "../lib/sha";
import ReportsScreen from "../screens/ReportsScreen";
import ReviewsScreen, { averageWords, starsWords } from "../screens/ReviewsScreen";
import { renderScreen } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

const yes = () => jest.fn(async () => ({ ok: true as const }));
const no = () => jest.fn(async () => ({ ok: false as const, reason: "cancelled" as const, message: "Not approved." }));
const LOW = "0b1e5c8a-3c1d-4a51-9a52-1f0d6a7a0001";
const KIND = "0b1e5c8a-3c1d-4a51-9a52-1f0d6a7a0002";

beforeEach(() => jest.clearAllMocks());

describe("Reviews screen", () => {
	it("shows the average, each review's stars in words, the low one flagged, and the reply waiting", async () => {
		await renderScreen(<ReviewsScreen />);
		expect(await screen.findByTestId("reviews-average")).toHaveTextContent("3.7 stars on average");
		expect(screen.getByLabelText("2 stars out of 5")).toBeTruthy();
		expect(screen.getByText("Low rating")).toBeTruthy();
		expect(screen.getByTestId(`review-payload-${LOW}`)).toHaveTextContent(/Hi Marcus,/);
		expect(screen.getByText(/Shown on Google/)).toBeTruthy();
	});

	it("posts only after Face ID, sending the digest of the exact words shown", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const answer = jest.spyOn(api, "answerApproval");
		const confirm = yes();
		await renderScreen(<ReviewsScreen confirm={confirm} />, api);
		const shown = (await screen.findByTestId(`review-payload-${LOW}`)).props.children as string;
		await fireEvent.press(screen.getByTestId(`review-approve-${LOW}`));
		await waitFor(() => expect(answer).toHaveBeenCalled());
		expect(confirm).toHaveBeenCalled();
		const [id, ans, digest] = answer.mock.calls[0]!;
		expect(id).toMatch(/^review:/);
		expect(ans).toBe("approve");
		expect(digest).toBe(await sha256Hex(shown));
		expect(await screen.findByTestId("reviews-notice")).toHaveTextContent(/Posted on Google/);
		await waitFor(() => expect(screen.queryByTestId(`review-waiting-${LOW}`)).toBeNull());
	});

	it("posts nothing when Face ID says no", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const answer = jest.spyOn(api, "answerApproval");
		await renderScreen(<ReviewsScreen confirm={no()} />, api);
		await fireEvent.press(await screen.findByTestId(`review-approve-${KIND}`));
		expect(await screen.findByTestId("reviews-notice")).toHaveTextContent("Not approved.");
		expect(answer).not.toHaveBeenCalled();
	});

	it("can't post while posting replies is off, and says how to turn it on", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		await api.setConnectionUses("google_business", ["read_reviews"]);
		const answer = jest.spyOn(api, "answerApproval");
		await renderScreen(<ReviewsScreen confirm={yes()} />, api);
		expect(await screen.findByTestId("reviews-cannot-reply")).toHaveTextContent(/Post replies you approve/);
		const post = screen.getByTestId(`review-approve-${LOW}`);
		expect(post.props.accessibilityState?.disabled).toBe(true);
		await fireEvent.press(post);
		expect(answer).not.toHaveBeenCalled();
	});

	it("his own words replace the waiting reply, by the digest of what was shown, and still wait", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const reply = jest.spyOn(api, "replyReview");
		await renderScreen(<ReviewsScreen />, api);
		const before = (await screen.findByTestId(`review-payload-${LOW}`)).props.children as string;
		await fireEvent.press(screen.getByTestId(`review-change-${LOW}`));
		await fireEvent.changeText(screen.getByTestId(`review-edit-${LOW}`), "Marcus, I'm sorry. I'll call you today. Bobby");
		await fireEvent.press(screen.getByTestId(`review-save-${LOW}`));
		await waitFor(() => expect(reply).toHaveBeenCalled());
		const [, text, replacing] = reply.mock.calls[0]!;
		expect(text).toBe("Marcus, I'm sorry. I'll call you today. Bobby");
		expect(replacing?.shown_sha256).toBe(await sha256Hex(before));
		expect(await screen.findByTestId(`review-payload-${LOW}`)).toHaveTextContent("Marcus, I'm sorry. I'll call you today. Bobby");
		expect(screen.getByTestId("reviews-notice")).toHaveTextContent(/wait for your yes/);
	});

	it("'I've seen it' clears the low-rating flag", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const seen = jest.spyOn(api, "reviewSeen");
		await renderScreen(<ReviewsScreen />, api);
		await fireEvent.press(await screen.findByTestId(`review-seen-${LOW}`));
		await waitFor(() => expect(seen).toHaveBeenCalledWith(LOW));
		await waitFor(() => expect(screen.queryByText("Low rating")).toBeNull());
	});

	it("when not connected, shows the command for the computer and no reviews", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		await api.disconnectConnection("google_business");
		await renderScreen(<ReviewsScreen />, api);
		expect(await screen.findByTestId("reviews-connect")).toHaveTextContent(/not connected/);
		expect(screen.getByText("pnpm connect google_business")).toBeTruthy();
		expect(screen.queryByTestId(`review-${LOW}`)).toBeNull();
	});

	it("words for stars", () => {
		expect(starsWords(1)).toBe("1 star out of 5");
		expect(starsWords(null)).toBe("No stars given");
		expect(averageWords(43)).toBe("4.3 stars on average");
		expect(averageWords(null)).toBe("No rating yet");
	});
});

describe("Review replies in Approve", () => {
	it("are listed with Face ID, and declining one posts nothing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const list = (await api.approvals()).approvals.filter((a) => a.kind === "review");
		expect(list).toHaveLength(2);
		expect(list.every((a) => a.needs_face_id)).toBe(true);
		const a = list[0]!;
		expect(a.payload_sha256).toBe(await sha256Hex(a.payload));
		expect((await api.answerApproval(a.id, "approve", "0".repeat(64))).outcome).toBe("changed");
		expect((await api.answerApproval(a.id, "decline", a.payload_sha256)).outcome).toBe("declined");
		expect((await api.reviews()).reviews.every((r) => r.reply === null || r.reply.state === "APPROVED")).toBe(true);
	});
});

describe("Reports screen", () => {
	it("draws each chart with its numbers read out, and the numbers table", async () => {
		await renderScreen(<ReportsScreen />);
		const chart = await screen.findByTestId("chart-answered");
		expect(chart.props.accessibilityRole).toBe("image");
		expect(chart.props.accessibilityLabel).toMatch(/^Calls answered\. Week of /);
		expect(chart.props.accessibilityLabel).toMatch(/so far: \d+$/);
		expect(screen.getByTestId("chart-paid").props.accessibilityLabel).toMatch(/\$/);
		expect(screen.getByText("The numbers")).toBeTruthy();
		expect(screen.getAllByText("Calls answered").length).toBeGreaterThan(1);
	});

	it("switches to months", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const reports = jest.spyOn(api, "reports");
		await renderScreen(<ReportsScreen />, api);
		await screen.findByTestId("chart-answered");
		await fireEvent.press(screen.getByTestId("reports-period-month"));
		await waitFor(() => expect(reports).toHaveBeenLastCalledWith("month"));
		await waitFor(() => expect(screen.getByTestId("chart-answered").props.accessibilityLabel).not.toMatch(/Week of/));
	});

	it("saves the weekly brief's day and time, and shows a refusal in words", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const set = jest.spyOn(api, "setWeeklyBrief");
		await renderScreen(<ReportsScreen />, api);
		expect(await screen.findByTestId("brief-when")).toHaveTextContent(/^Off: Mondays at 08:00/);
		await fireEvent(screen.getByTestId("brief-switch"), "valueChange", true);
		await fireEvent.press(screen.getByTestId("brief-day-4"));
		await fireEvent.changeText(screen.getByTestId("brief-time"), "7:30");
		await fireEvent.press(screen.getByTestId("brief-save"));
		expect(await screen.findByTestId("reports-notice")).toHaveTextContent(/like 08:00/);
		await fireEvent.changeText(screen.getByTestId("brief-time"), "07:30");
		await fireEvent.press(screen.getByTestId("brief-save"));
		await waitFor(() => expect(set).toHaveBeenLastCalledWith({ enabled: true, weekday: 4, at: "07:30" }));
		expect(await screen.findByTestId("brief-when")).toHaveTextContent(/^On: Thursdays at 07:30/);
		await act(async () => {});
	});
});

describe("Reviews and Reports in More, and push links", () => {
	it("are listed, and a review push opens Reviews", () => {
		const places = groupsFor().flatMap((g) => g.places.map((p) => p.href));
		expect(places).toEqual(expect.arrayContaining(["/reviews", "/reports"]));
		expect(hrefFor({ tab: "reviews", id: LOW })).toBe("/reviews");
		// The computer's low-review push (tab `reviews`, D-167) opens Reviews, not Today.
		expect(pushHref({ link: { tab: "reviews", id: LOW } })).toBe("/reviews");
		expect(pushHref({ link: { tab: "reviews" } })).toBe("/reviews");
	});
});

describe("GandalfClient reviews", () => {
	type Call = { url: string; init: RequestInit | undefined };
	it("calls each route with the documented body", async () => {
		const calls: Call[] = [];
		const c = new GandalfClient({
			baseUrl: "https://office.example",
			token: "t",
			fetch: async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
			},
		});
		await c.reviews();
		await c.reviewSeen("r1");
		await c.writeReview("r1");
		await c.replyReview("r1", "Thanks", { approval_id: "review:x", shown_sha256: "a".repeat(64) });
		await c.reports("month", 3);
		await c.weeklyBrief();
		await c.setWeeklyBrief({ enabled: true, weekday: 1, at: "08:00" });
		expect(calls.map((x) => `${x.init?.method ?? "GET"} ${x.url.replace("https://office.example/m/v1", "")}`)).toEqual([
			"GET /reviews",
			"POST /reviews/r1/seen",
			"POST /reviews/r1/write",
			"POST /reviews/r1/reply",
			"GET /reports?period=month&count=3",
			"GET /reports/weekly-brief",
			"POST /reports/weekly-brief",
		]);
		expect(JSON.parse(String(calls[3]?.init?.body))).toEqual({ text: "Thanks", replacing: { approval_id: "review:x", shown_sha256: "a".repeat(64) } });
		expect(JSON.parse(String(calls[6]?.init?.body))).toEqual({ enabled: true, weekday: 1, at: "08:00" });
	});
});
