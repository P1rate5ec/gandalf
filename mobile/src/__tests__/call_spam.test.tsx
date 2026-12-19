// Lane leadintake (D-188): from a call's screen the owner blocks or unblocks its number; an
// urgent call's number cannot be blocked from it.
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { MockGandalf } from "../api/mock";
import CallScreen from "../screens/CallScreen";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

describe("Call screen: blocking a number", () => {
	it("blocks, says the call is spam, then unblocks", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const block = jest.spyOn(api, "blockNumber");
		const unblock = jest.spyOn(api, "unblockNumber");
		setParams({ id: U(503) });
		await renderScreen(<CallScreen />, api);
		await fireEvent.press(await screen.findByTestId("call-block"));
		await waitFor(() => expect(block).toHaveBeenCalledWith(U(503)));
		expect(await screen.findByTestId("call-spam-words")).toHaveTextContent(/Spam: a number you blocked/);
		await fireEvent.press(await screen.findByTestId("call-unblock"));
		await waitFor(() => expect(unblock).toHaveBeenCalledWith(U(503)));
		await waitFor(() => expect(screen.getByTestId("call-spam-words")).toHaveTextContent(/Not spam/));
		expect(screen.getByTestId("call-block")).toBeTruthy();
	});

	it("offers no block on an urgent call", async () => {
		setParams({ id: U(501) });
		await renderScreen(<CallScreen />, new MockGandalf({ delayMs: 0 }));
		await screen.findByTestId("call-spam-words");
		expect(screen.queryByTestId("call-block")).toBeNull();
	});
});
