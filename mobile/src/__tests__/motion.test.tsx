// Motion and haptics (D-171): springy press feedback, messages that spring in, thinking dots and the
// drawer's spring, all on the native driver and all still when the phone asks for reduced motion; and
// a light tap of feedback on send, approve, a chip and opening the drawer.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AccessibilityInfo, Animated, Text } from "react-native";
import { MockGandalf } from "../api/mock";
import HomeScreen, { CHIPS } from "../screens/HomeScreen";
import { DrawerPanel, DrawerProvider, useDrawer } from "../ui/Drawer";
import { Appear, PRESS_SCALE, PressableScale, primeReduceMotion, resetReduceMotionForTests, TypingDots } from "../ui/motion";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const Haptics = jest.requireMock("expo-haptics") as { impactAsync: jest.Mock; selectionAsync: jest.Mock; notificationAsync: jest.Mock };
const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const DEPOSIT = `message:${U(802)}`;

let reduce = false;
let spring: jest.SpyInstance;
let timing: jest.SpyInstance;
let loop: jest.SpyInstance;

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
	reduce = false;
	resetReduceMotionForTests();
	jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(async () => reduce);
	spring = jest.spyOn(Animated, "spring");
	timing = jest.spyOn(Animated, "timing");
	loop = jest.spyOn(Animated, "loop");
});

/** As the app does at start: the phone's answer is known before anything draws. */
const prime = () => act(async () => void (await primeReduceMotion()));
afterEach(() => {
	jest.restoreAllMocks();
});

/** Let the reduce-motion answer arrive and its re-render settle. */
const settle = () => act(async () => {});

const nativeOnly = (m: jest.SpyInstance) => m.mock.calls.every(([, cfg]) => (cfg as { useNativeDriver?: boolean }).useNativeDriver === true);

describe("press feedback", () => {
	it("sinks on touch and springs back, on the native driver", async () => {
		const onPress = jest.fn();
		await prime();
		await render(
			<PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel="Go" testID="p">
				<Text>Go</Text>
			</PressableScale>,
		);
		await settle();
		await fireEvent(screen.getByTestId("p"), "pressIn");
		await fireEvent(screen.getByTestId("p"), "pressOut");
		await fireEvent.press(screen.getByTestId("p"));
		expect(onPress).toHaveBeenCalledTimes(1);
		expect(spring).toHaveBeenCalledTimes(2);
		expect(spring.mock.calls[0]![1]).toMatchObject({ toValue: PRESS_SCALE, useNativeDriver: true });
		expect(spring.mock.calls[1]![1]).toMatchObject({ toValue: 1, useNativeDriver: true });
	});

	it("passes the pressed state to a style function", async () => {
		await prime();
		await render(
			<PressableScale
				onPress={() => {}}
				accessibilityRole="button"
				accessibilityLabel="Go"
				testID="p"
				style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
			>
				<Text>Go</Text>
			</PressableScale>,
		);
		await settle();
		await fireEvent(screen.getByTestId("p"), "pressIn");
		expect(screen.getByTestId("p")).toHaveStyle({ opacity: 0.5 });
	});
});

describe("Reduce Motion: nothing moves", () => {
	beforeEach(() => {
		reduce = true;
	});

	it("a press changes colour but does not scale", async () => {
		const onPress = jest.fn();
		await prime();
		await render(
			<PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel="Go" testID="p">
				<Text>Go</Text>
			</PressableScale>,
		);
		await settle();
		await fireEvent(screen.getByTestId("p"), "pressIn");
		await fireEvent(screen.getByTestId("p"), "pressOut");
		await fireEvent.press(screen.getByTestId("p"));
		expect(onPress).toHaveBeenCalledTimes(1);
		expect(spring).not.toHaveBeenCalled();
	});

	it("a message is simply there: full opacity, no slide", async () => {
		await prime();
		await render(
			<Appear testID="a">
				<Text>Hello</Text>
			</Appear>,
		);
		await settle();
		expect(screen.getByTestId("a")).toHaveStyle({ opacity: 1, transform: [{ translateY: 0 }] });
		expect(spring).not.toHaveBeenCalled();
		expect(timing).not.toHaveBeenCalled();
	});

	it("the thinking dots stand still", async () => {
		await prime();
		await render(<TypingDots color="#888888" />);
		await settle();
		expect(screen.getByTestId("typing-dots", { includeHiddenElements: true })).toBeTruthy();
		expect(loop).not.toHaveBeenCalled();
	});

	it("the drawer opens without a slide", async () => {
		await prime();
		await renderScreen(<DrawerPanel visible onClose={() => {}} onNavigate={() => {}} />);
		await settle();
		expect(screen.getByTestId("drawer")).toBeTruthy();
		expect(spring).not.toHaveBeenCalled();
		expect(timing).not.toHaveBeenCalled();
	});
});

describe("before the phone has answered", () => {
	it("nothing moves until the phone says motion is fine", async () => {
		let answer: (on: boolean) => void = () => {};
		(AccessibilityInfo.isReduceMotionEnabled as unknown as jest.Mock).mockImplementation(() => new Promise<boolean>((r) => (answer = r)));
		await render(
			<Appear testID="a">
				<Text>Hello</Text>
			</Appear>,
		);
		expect(screen.getByTestId("a")).toHaveStyle({ opacity: 1, transform: [{ translateY: 0 }] });
		expect(spring).not.toHaveBeenCalled();
		await act(async () => answer(false));
	});
});

describe("with motion on", () => {
	it("a message fades and springs in, on the native driver", async () => {
		await prime();
		await render(
			<Appear testID="a">
				<Text>Hello</Text>
			</Appear>,
		);
		await settle();
		expect(spring).toHaveBeenCalled();
		expect(timing).toHaveBeenCalled();
		expect(nativeOnly(spring) && nativeOnly(timing)).toBe(true);
	});

	it("the thinking dots bob in a loop, on the native driver", async () => {
		await prime();
		await render(<TypingDots color="#888888" />);
		await settle();
		expect(loop).toHaveBeenCalledTimes(3);
		expect(nativeOnly(timing)).toBe(true);
	});

	it("the drawer springs open on the native driver", async () => {
		await prime();
		await renderScreen(<DrawerPanel visible onClose={() => {}} onNavigate={() => {}} />);
		await settle();
		expect(spring).toHaveBeenCalled();
		expect(nativeOnly(spring)).toBe(true);
	});

	it("Home shows the thinking dots while Gandalf works", async () => {
		await prime();
		await renderScreen(<HomeScreen pollMs={60_000} />);
		await fireEvent.changeText(screen.getByTestId("ask-input"), "Who owes me money?");
		await fireEvent.press(screen.getByTestId("ask-send"));
		expect(await screen.findByTestId("ask-steps")).toBeTruthy();
		expect(screen.getByTestId("typing-dots", { includeHiddenElements: true })).toBeTruthy();
	});
});

describe("haptics", () => {
	it("a light tap on send", async () => {
		await prime();
		await renderScreen(<HomeScreen pollMs={60_000} />);
		await fireEvent.changeText(screen.getByTestId("ask-input"), "Any new leads?");
		await fireEvent.press(screen.getByTestId("ask-send"));
		expect(Haptics.impactAsync).toHaveBeenCalledWith("light");
	});

	it("a selection tick on a suggestion chip", async () => {
		await prime();
		await renderScreen(<HomeScreen pollMs={60_000} />);
		await fireEvent.press(await screen.findByTestId(`chip-${CHIPS[0]!.key}`));
		expect(Haptics.selectionAsync).toHaveBeenCalled();
	});

	it("a selection tick on Approve, before Face ID is asked; no impact buzz until the answer", async () => {
		const confirm = jest.fn(async () => {
			expect(Haptics.selectionAsync).toHaveBeenCalled();
			expect(Haptics.impactAsync).not.toHaveBeenCalled();
			return { ok: true as const };
		});
		await prime();
		await renderScreen(<HomeScreen pollMs={60_000} confirm={confirm} />, new MockGandalf({ delayMs: 0 }));
		await fireEvent.press(await screen.findByTestId(`review-${DEPOSIT}`));
		Haptics.impactAsync.mockClear();
		Haptics.selectionAsync.mockClear();
		await fireEvent.press(screen.getByTestId(`approve-${DEPOSIT}`));
		await waitFor(() => expect(confirm).toHaveBeenCalled());
		expect(Haptics.selectionAsync).toHaveBeenCalled();
		// And the result is felt too.
		await waitFor(() => expect(Haptics.notificationAsync).toHaveBeenCalledWith("success"));
	});

	it("a selection tick when the drawer opens", async () => {
		function Opener() {
			const d = useDrawer();
			return (
				<Text onPress={d.open} accessibilityRole="button" testID="opener">
					Open
				</Text>
			);
		}
		await prime();
		await renderScreen(
			<DrawerProvider>
				<Opener />
			</DrawerProvider>,
		);
		await fireEvent.press(screen.getByTestId("opener"));
		expect(Haptics.selectionAsync).toHaveBeenCalled();
		expect(await screen.findByTestId("drawer")).toBeTruthy();
	});
});
