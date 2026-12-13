// The recovery screen (D-159): a screen that throws shows plain words and "Try again", never the
// error's own text.
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { AppErrorBoundary, RouteErrorBoundary } from "../ui/Recovery";

let broken = true;
function Fragile() {
	if (broken) throw new Error("secret words from a customer, 192.168.1.20");
	return <Text>Back to normal</Text>;
}

beforeEach(() => {
	broken = true;
	jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
});

test("a throw shows the recovery screen, in plain words, without the error's text", async () => {
	await render(
		<AppErrorBoundary>
			<Fragile />
		</AppErrorBoundary>,
	);
	expect(screen.getByText("Something went wrong on this screen")).toBeTruthy();
	expect(screen.getByText(/Nothing was sent or approved/)).toBeTruthy();
	expect(screen.queryByText(/secret words/)).toBeNull();
	expect(screen.queryByText(/192\.168/)).toBeNull();
	const retry = screen.getByRole("button", { name: "Try again" });
	broken = false;
	await fireEvent.press(retry);
	expect(screen.getByText("Back to normal")).toBeTruthy();
});

test("a retry that breaks again shows the recovery screen again", async () => {
	await render(
		<AppErrorBoundary>
			<Fragile />
		</AppErrorBoundary>,
	);
	await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
	expect(screen.getByTestId("recovery-screen")).toBeTruthy();
});

test("the route boundary calls expo-router's retry", async () => {
	const retry = jest.fn(async () => {});
	await render(<RouteErrorBoundary error={new Error("x")} retry={retry} />);
	await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
	expect(retry).toHaveBeenCalledTimes(1);
});
